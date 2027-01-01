import {
  type CallExpression, ClassMethodMember, type ClassStatement, FunctionParameter, Identifier, NamedArgument, NewExpression, type TypeParameter
} from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { AnalysisSymbol, Scope } from "./model";
import {
  type AnalysisType, FunctionType, FunctionTypeParameter, NamedType, ObjectType, UNKNOWN_TYPE, arrayType,
  functionType, isUnknownType, namedType, typeToString
} from "./types";
import { classConstructorParameters, reorderNamedArgumentTypes, typeParameterNameList } from "./callParameters";
import { selectBestConstructorOverload } from "./overloads";
import { validateCallArguments } from "./callDiagnostics";
import type { TypeChecker } from "./TypeChecker";

export function inferConstructedType(
  checker: TypeChecker,
  newExpression: NewExpression | CallExpression,
  classStatement: ClassStatement,
  explicitTypeArguments: AnalysisType[],
  scope: Scope,
  expectedType?: AnalysisType
): AnalysisType {
  const instanceName = newExpression.callee instanceof Identifier &&
    checker.classStatementsByName.get(newExpression.callee.name) === classStatement
    ? newExpression.callee.name : classStatement.name.name;
  const typeParameters = classStatement.typeParameters ?? [];
  const typeParameterNames = typeParameterNameList(typeParameters);
  const substitutions = new Map<string, AnalysisType>();
  const explicitTypeParameterNames = new Set<string>();
  for (let index = 0; index < typeParameterNames.length; index += 1) {
    const typeParameterName = typeParameterNames[index]!;
    const explicitTypeArgument = explicitTypeArguments[index];
    if (explicitTypeArgument) {
      substitutions.set(typeParameterName, explicitTypeArgument);
      explicitTypeParameterNames.add(typeParameterName);
    }
  }

  const signatures = classStatement.members.filter((member): member is ClassMethodMember =>
    member instanceof ClassMethodMember && member.name.name === "constructor" && (classStatement.declared || member.missingBody === true)
  );
  let selected: ClassMethodMember | undefined;
  if (signatures.length > 1) {
    // Keep the surrounding shape of each parameter while comparing candidates.
    // The chosen signature supplies the evidence for any missing type arguments.
    const candidates = new Map(substitutions);
    for (const name of typeParameterNames) {
      if (!candidates.has(name)) candidates.set(name, UNKNOWN_TYPE);
    }
    selected = selectBestConstructorOverload(checker, signatures, newExpression, scope, candidates);
  }
  const declaredType = constructorFunctionType(checker, classStatement, scope, new Set(), selected);
  let constructorType = declaredType;
  if (substitutions.size > 0) {
    constructorType = checker.substituteTypeParameters(constructorType, substitutions) as FunctionType;
  }

  if (classStatement.name.name === "Promise" && !explicitTypeParameterNames.has("T")) {
    checker.trackPromiseResolver(newExpression);
  }
  const sourceTypes = checker.withTypeParametersResult<AnalysisType[]>(typeParameterNames, (): AnalysisType[] =>
    checker.visitConstructorArgumentsWithContext(newExpression, scope, constructorType)
  );
  const args = newExpression.args ?? [];
  const argumentTypes = args.some(argument => argument instanceof NamedArgument)
    ? reorderNamedArgumentTypes(args, sourceTypes, constructorType)
    : sourceTypes;

  const typeParameterSet = new Set(typeParameterNames);
  if (expectedType) {
    checker.inferTypeParameterSubstitutions(
      namedType(instanceName, typeParameterNames.map((name) => namedType(name))),
      expectedType,
      typeParameterSet,
      explicitTypeParameterNames,
      substitutions
    );
  }
  for (let index = 0; index < constructorType.parameters.length && index < argumentTypes.length; index += 1) {
    checker.inferTypeParameterSubstitutions(
      constructorType.parameters[index]!.type,
      argumentTypes[index]!,
      typeParameterSet,
      explicitTypeParameterNames,
      substitutions
    );
  }
  checker.inferPromiseConstructorTypeArgument(newExpression, classStatement, substitutions, explicitTypeParameterNames);

  // Infer against the declared parameter first. Keep a compatible named
  // default as the contextual type for a structural object literal.
  for (const parameter of typeParameters) {
    const name = parameter.name.name;
    const inferred = substitutions.get(name);
    if (inferred && (!(inferred instanceof ObjectType) || !parameter.defaultType || explicitTypeParameterNames.has(name))) continue;
    const fallback = defaultTypeArgumentForTypeParameter(checker, parameter, scope);
    if (!inferred || (fallback instanceof NamedType && checker.isTypeAssignable(inferred, fallback))) {
      substitutions.set(name, fallback);
    }
  }

  const finalConstructorType = checker.substituteTypeParameters(declaredType, substitutions) as FunctionType;
  if (selected) {
    checker.recordCallResolution(newExpression, declaredType, signatures.indexOf(selected), finalConstructorType, true);
  }
  const finalArgumentTypes = checker.visitConstructorArgumentsWithContext(newExpression, scope, finalConstructorType);
  validateCallArguments(checker, newExpression, finalConstructorType, finalArgumentTypes);

  const typeArguments = typeParameterNames.map((typeParameterName): AnalysisType =>
    substitutions.get(typeParameterName) ?? namedType(typeParameterName));
  checker.validateTypeParameterConstraints(typeParameters, typeArguments, newExpression.callee, scope);
  return namedType(instanceName, typeArguments);
}

function defaultTypeArgumentForTypeParameter(
  checker: TypeChecker,
  typeParameter: TypeParameter | undefined,
  scope: Scope
): AnalysisType {
  if (!typeParameter) {
    return UNKNOWN_TYPE;
  }
  return checker.resolveTypeAnnotation(typeParameter.defaultType, scope)
    ?? namedType(typeParameter.name.name);
}

export function constructorFunctionType(
  checker: TypeChecker,
  classStatement: ClassStatement,
  scope: Scope,
  derived = new Set<ClassStatement>(),
  selected?: ClassMethodMember
): FunctionType {
  const typeParameterNames = typeParameterNameList(classStatement.typeParameters ?? []);
  return checker.withTypeParametersResult<FunctionType>(typeParameterNames, (): FunctionType => {
    const declared = selected?.parameters ?? classConstructorParameters(classStatement);
    const parameters: FunctionTypeParameter[] = [];
    const classScope = checker.bound.scopeByNode.get(classStatement);
    for (const parameter of declared ?? []) {
      const name = bindingNameText(parameter.name);
      let type = checker.resolveTypeAnnotation(parameter.typeAnnotation, scope);
      const explicit = parameter instanceof FunctionParameter ? parameter : undefined;
      if (!type && !explicit) {
        const bound = classScope?.symbols.get(name)?.type;
        type = bound && !isUnknownType(bound) ? bound : checker.inferLooseInitializerType(parameter.defaultValue) ?? undefined;
      }
      parameters.push(new FunctionTypeParameter(
        name,
        type ?? UNKNOWN_TYPE,
        undefined,
        parameter.defaultValue !== undefined || explicit?.optional === true || explicit?.rest === true,
        explicit?.rest === true
      ));
    }
    if (!declared && classStatement.extendsType &&
        (!classStatement.extendsArguments || checker.expressionTypes.has(classStatement.extendsType)) &&
        !derived.has(classStatement)) {
      derived.add(classStatement);
      const baseType = checker.baseType(classStatement.extendsType);
      if (checker.expressionTypes.has(classStatement.extendsType) &&
          (!(baseType instanceof NamedType) || !checker.classStatementsByName.has(baseType.name))) {
        parameters.push(new FunctionTypeParameter("args", arrayType(UNKNOWN_TYPE), undefined, true, true));
      }
      if (baseType instanceof NamedType) {
        const base = checker.classStatementsByName.get(baseType.name);
        if (base && !derived.has(base)) {
          const baseScope = checker.bound.scopeByNode.get(base)?.parent ?? scope;
          const baseConstructor = constructorFunctionType(checker, base, baseScope, derived);
          const inherited = checker.substituteTypeParameters(baseConstructor, checker.typeParameterSubstitutions(base.typeParameters, baseType));
          if (inherited instanceof FunctionType) parameters.push(...inherited.parameters);
        }
      }
    }
    return functionType(
      parameters,
      namedType(classStatement.name.name, typeParameterNames.map((typeParameterName) => namedType(typeParameterName))),
      typeParameterNames,
      checker.typeParameterConstraintMap(classStatement.typeParameters ?? [], scope)
    );
  });
}

export function validateBaseConstructorCall(checker: TypeChecker, statement: ClassStatement, scope: Scope): void {
  if (!statement.extendsType || (!statement.primaryConstructorParameters && !statement.extendsArguments)) return;
  const parameterSymbols = new Map<string, AnalysisSymbol>();
  for (const parameter of statement.primaryConstructorParameters ?? []) {
    const parameterType = checker.resolveTypeAnnotation(parameter.typeAnnotation, scope)
      ?? (parameter.defaultValue ? checker.visitExpression(parameter.defaultValue, scope) : UNKNOWN_TYPE);
    parameterSymbols.set(parameter.name.name, new AnalysisSymbol(
      parameter.name.name,
      "parameter",
      parameter.name,
      -1,
      parameter.isReadonly === true || parameter.declarationKind === "const" || parameter.declarationKind === "val",
      false,
      undefined,
      undefined,
      parameterType,
      typeToString(parameterType)
    ));
  }
  const constructorScope = new Scope(statement, parameterSymbols, [], scope.parent ?? scope);
  const name = statement.extendsType.name;
  const resolvedBaseType = checker.classStatementsByName.has(name) ? namedType(name) : checker.typeFromTypeNameLoose(name);
  if (resolvedBaseType instanceof NamedType) {
    const baseClass = checker.classStatementsByName.get(resolvedBaseType.name);
    if (baseClass) {
      const substitutions = checker.typeParameterSubstitutions(baseClass.typeParameters, resolvedBaseType);
      const constructorType = checker.substituteTypeParameters(
        constructorFunctionType(checker, baseClass, constructorScope),
        substitutions
      ) as FunctionType;
      const call = new NewExpression(statement.extendsType, statement.extendsArguments ?? []);
      const argumentTypes = checker.visitConstructorArgumentsWithContext(call, constructorScope, constructorType);
      if (checker.validateTypes) {
        validateCallArguments(checker, call, constructorType, argumentTypes);
      }
      return;
    }
  }
  for (const argument of statement.extendsArguments ?? []) checker.visitExpression(argument, constructorScope);
}
