import { type CallableMember, CallExpression, Expr, InterfaceMethodMember, NewExpression } from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { Scope } from "./model";
import {
  type AnalysisType, FunctionType, FunctionTypeParameter, NamedType, UNKNOWN_TYPE, builtinType, functionType,
  isUnknownType, typeToString
} from "./types";
import { transformTypeMap } from "./genericCalls";
import type { TypeChecker } from "./TypeChecker";
import { typeParameterNameList, constTypeParameterNameSet } from "./callParameters";

export function isCallableOverloadMatch(
  checker: TypeChecker,
  calleeType: FunctionType,
  argumentTypes: AnalysisType[]
): boolean {
  if (checker.isCallableMatch(calleeType, argumentTypes)) {
    return true;
  }
  if ((calleeType.typeParameters?.length ?? 0) === 0) {
    return false;
  }
  const instantiated = checker.instantiateFunctionType(calleeType, [], argumentTypes);
  return checker.isCallableMatch(instantiated, argumentTypes)
    && checker.satisfiesFunctionTypeArgumentConstraints(calleeType, instantiated);
}

export function collectInterfaceCallableOverloads(
  checker: TypeChecker,
  type: NamedType,
  visited = new Set<string>()
): FunctionType[] {
  const cacheKey = typeToString(type);
  if (visited.has(cacheKey)) {
    return [];
  }
  visited.add(cacheKey);

  const interfaceStatement = checker.interfaceStatementsByName.get(type.name);
  if (!interfaceStatement) {
    return [];
  }

  const interfaceSubstitutions = checker.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
  const overloads: FunctionType[] = [];

  for (const interfaceMember of interfaceStatement.members) {
    if (!(interfaceMember instanceof InterfaceMethodMember) || interfaceMember.name.name !== "call") {
      continue;
    }
    const methodMember = interfaceMember as InterfaceMethodMember;
    const ownerTypeParameters = checker.interfaceMemberOwnerTypeParameters.get(methodMember)
      ?? interfaceStatement.typeParameters;
    // Merged declarations can bind their own type parameters.
    const substitutions = ownerTypeParameters === interfaceStatement.typeParameters
      ? interfaceSubstitutions
      : checker.typeParameterSubstitutions(ownerTypeParameters, type);

    const methodTypeParameterNames = typeParameterNameList(methodMember.typeParameters ?? []);
    const availableTypeParameterNames: string[] = [...substitutions.keys(), ...methodTypeParameterNames];
    const methodType = checker.withTypeParametersResult<FunctionType>(availableTypeParameterNames, (): FunctionType => {
      const methodParameters: FunctionTypeParameter[] = [];
      for (const parameter of methodMember.parameters) {
        if (parameter.thisParameter === true) continue;
        methodParameters.push(new FunctionTypeParameter(
          bindingNameText(parameter.name),
          checker.typeFromAnnotationLooseWithTypeParameters(
            parameter.typeAnnotation,
            availableTypeParameterNames,
            cacheKey
          ) ?? UNKNOWN_TYPE,
          undefined,
          parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
          parameter.rest === true
        ));
      }
      return functionType(
        methodParameters,
        checker.typeFromAnnotationLooseWithTypeParameters(
          methodMember.returnType,
          availableTypeParameterNames,
          cacheKey
        ) ?? builtinType("void"),
        methodTypeParameterNames,
        checker.typeParameterConstraintMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, cacheKey),
        checker.typeParameterDefaultMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, cacheKey),
        undefined,
        constTypeParameterNameSet(methodMember.typeParameters ?? [])
      );
    });
    const resolvedOverload = functionType(
      methodType.parameters.map((parameter) => new FunctionTypeParameter(
        parameter.name,
        checker.substituteTypeParameters(parameter.type, substitutions),
        parameter.receiver || undefined,
        parameter.optional,
        parameter.rest || undefined
      )),
      checker.substituteTypeParametersDeferred(methodType.returnType, substitutions),
      methodType.typeParameters,
      transformTypeMap(
        methodType.typeParameterConstraints,
        (constraint) => checker.substituteTypeParameters(constraint, substitutions)
      ),
      transformTypeMap(
        methodType.typeParameterDefaults,
        (defaultType) => checker.substituteTypeParameters(defaultType, substitutions)
      ),
      methodType.assertion,
      methodType.constTypeParameters
    );
    overloads.push(resolvedOverload);
  }

  for (const parentType of interfaceStatement.extendsTypes ?? []) {
    const resolvedParentType = checker.substituteTypeParameters(
      checker.typeFromTypeNameLoose(parentType.name),
      interfaceSubstitutions
    );
    if (!(resolvedParentType instanceof NamedType)) {
      continue;
    }
    overloads.push(...collectInterfaceCallableOverloads(checker, resolvedParentType, visited));
  }

  return overloads;
}

export function selectBestConstructorOverload<T extends CallableMember>(
  checker: TypeChecker,
  overloads: T[],
  newExpression: NewExpression | CallExpression,
  scope?: Scope,
  classArguments?: Map<string, AnalysisType>
): T {
  // Class type arguments belong to the enclosing class, not the method.
  const explicitTypeArgumentCount = classArguments ? 0 : newExpression.typeArguments?.length ?? 0;
  if (explicitTypeArgumentCount > 0) {
    const candidates = overloads.filter((overload) =>
      (overload.typeParameters?.length ?? 0) >= explicitTypeArgumentCount
    );
    if (candidates.length > 0) {
      overloads = candidates;
    } else {
      const largestOverload = overloads.reduce((largest, overload) =>
        (overload.typeParameters?.length ?? 0) > (largest.typeParameters?.length ?? 0) ? overload : largest
      );
      return largestOverload;
    }
  }
  if (overloads.length === 1) {
    return overloads[0]!;
  }
  // An imported initializer belongs to the declaring module's scope.
  // Only inspect arity when its arguments cannot be visited here.
  if (!scope || !checker.validateTypes) {
    const argumentCount = newExpression.args?.length ?? 0;
    for (const overload of overloads) {
      const parameters = overload.parameters;
      const requiredCount = parameters.filter((parameter) =>
        parameter.optional !== true && parameter.defaultValue === undefined && parameter.rest !== true
      ).length;
      const hasRestParameter = parameters[parameters.length - 1]?.rest === true;
      if (argumentCount >= requiredCount && (hasRestParameter || argumentCount <= parameters.length)) {
        return overload;
      }
    }
    return overloads[0]!;
  }
  const argTypes: AnalysisType[] = (newExpression.args ?? []).map(
    (arg: Expr): AnalysisType => checker.visitExpression(arg, scope)
  );
  for (const overload of overloads) {
    const typeParameters = overload.typeParameters ?? [];
    const typeParamNames = classArguments ? [...classArguments.keys()] : typeParameterNameList(typeParameters);
    const constraints = checker.typeParameterConstraintMap(typeParameters, scope);
    const params = overload.parameters.map((parameter) => {
      const type = checker.typeFromAnnotationLooseWithTypeParameters(parameter.typeAnnotation, typeParamNames) ?? UNKNOWN_TYPE;
      const expected = classArguments ? checker.substituteTypeParameters(type, classArguments)
        : type instanceof NamedType && typeParamNames.includes(type.name)
        ? constraints?.get(type.name) ?? UNKNOWN_TYPE
        : type;
      return {
        type: expected,
        optional: parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
        rest: parameter.rest === true
      };
    });
    const restParam = params[params.length - 1]?.rest ? params[params.length - 1] : undefined;
    const fixedParams = restParam ? params.slice(0, -1) : params;
    const requiredCount = fixedParams.filter((p) => !p.optional).length;
    if (argTypes.length < requiredCount) continue;
    if (!restParam && argTypes.length > fixedParams.length) continue;
    const allMatch = argTypes.every((argType: AnalysisType, index: number): boolean => {
      const param = fixedParams[index] ?? restParam;
      if (!param) return false;
      const paramType = restParam && index >= fixedParams.length
        ? checker.restParameterExpectedTypeAt(restParam.type, index - fixedParams.length)
        : param.type;
      return isUnknownType(paramType) || isUnknownType(argType) || checker.isTypeAssignable(argType, paramType);
    });
    if (allMatch) return overload;
  }
  return overloads[0]!;
}
