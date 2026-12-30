import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { baseTypeName } from "./typeNames";
import {
  CallExpression, ClassMethodMember, ClassStatement, Expr, FunctionParameter, type FunctionStatement,
  NamedArgument, type TypeParameter
} from "compiler/syntax/ast";
import {
  type AnalysisType, ArrayType, BuiltinType, FunctionType, FunctionTypeParameter, TupleType, UnionType,
  UNKNOWN_TYPE
} from "./types";
import { propertyTypeWithUndefined } from "./propertyNames";

export function classConstructorParameters(statement: ClassStatement) {
  const constructor = statement.members.find(
    (member): member is ClassMethodMember => member instanceof ClassMethodMember && member.name.name === "constructor"
  );
  return constructor?.parameters ?? statement.primaryConstructorParameters;
}

export function inheritedClassConstructor(
  statement: ClassStatement,
  parentOf: (current: ClassStatement) => ClassStatement | undefined
) {
  const seen = new Set<ClassStatement>();
  let current: ClassStatement | undefined = statement;
  while (current && !seen.has(current)) {
    seen.add(current);
    const parameters = classConstructorParameters(current);
    if (parameters) return parameters;
    current = parentOf(current);
  }
  return undefined;
}

export function declaredParameterNames(
  declaration: ClassStatement | FunctionStatement,
  declarations: ReadonlyMap<string, ClassStatement | FunctionStatement>
): string[] | undefined {
  const parameters = declaration instanceof ClassStatement
    ? inheritedClassConstructor(declaration, current => {
      if (!current.extendsType || current.extendsArguments) return undefined;
      const parent = declarations.get(baseTypeName(current.extendsType.name));
      return parent instanceof ClassStatement ? parent : undefined;
    })
    : declaration.parameters;
  return parameters?.filter(parameter => !(parameter instanceof FunctionParameter && parameter.thisParameter))
    .map(parameter => bindingNameText(parameter.name));
}

export function expectedTypeForFunctionParameter(
  parameter: FunctionTypeParameter,
  expectedType: AnalysisType = parameter.type
): AnalysisType {
  return parameter.optional && !parameter.rest ? propertyTypeWithUndefined(expectedType) : expectedType;
}

export function callArgumentCountIsCompatible(
  call: CallExpression,
  calleeType: FunctionType
): boolean {
  const providedCount = call.args.length;
  const lastParameter = calleeType.parameters[calleeType.parameters.length - 1];
  const restParameter = lastParameter?.rest ? lastParameter : undefined;
  const fixedParameters = restParameter ? calleeType.parameters.slice(0, -1) : calleeType.parameters;
  const requiredCount = fixedParameters.filter((parameter) => !parameter.optional).length;
  if (providedCount < requiredCount) {
    return false;
  }
  if (restParameter?.type instanceof TupleType) {
    const restElements = restParameter.type.elements;
    const lastRestElement = restElements[restElements.length - 1];
    const hasVariadicTail = lastRestElement instanceof ArrayType;
    let minimumRestCount = restElements.length - (hasVariadicTail ? 1 : 0);
    while (minimumRestCount > 0) {
      const element = restElements[minimumRestCount - 1]!;
      const isOptional = element instanceof UnionType && element.types.some(
        (member) => member instanceof BuiltinType && member.name === "undefined"
      );
      if (!isOptional) break;
      minimumRestCount -= 1;
    }
    const providedRestCount = providedCount - fixedParameters.length;
    if (providedRestCount < minimumRestCount) {
      return false;
    }
    if (!hasVariadicTail && providedRestCount > restElements.length) {
      return false;
    }
  }
  if (!restParameter && providedCount > fixedParameters.length) {
    return false;
  }
  return true;
}

/**
 * Reorders the written-order argument types of a call that uses named
 * arguments into the callee's positional parameter order. Positional
 * arguments fill parameters left to right; named arguments target the
 * parameter matching their name. Slots without a provided value keep
 * `UNKNOWN_TYPE`. Used to feed generic inference as if the call were
 * positional.
 */
export function reorderNamedArgumentTypes(
  args: Expr[],
  argumentTypes: AnalysisType[],
  calleeType: FunctionType
): AnalysisType[] {
  const parameterNames = calleeType.parameters.map((parameter) => parameter.name);
  const ordered: AnalysisType[] = parameterNames.map((): AnalysisType => UNKNOWN_TYPE);
  let positionalIndex = 0;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const argumentType = argumentTypes[index] ?? UNKNOWN_TYPE;
    if (argument instanceof NamedArgument) {
      const parameterIndex = parameterNames.indexOf((argument as NamedArgument).name.name);
      if (parameterIndex >= 0) {
        ordered[parameterIndex] = argumentType;
      }
      continue;
    }
    if (positionalIndex < ordered.length) {
      ordered[positionalIndex] = argumentType;
    }
    positionalIndex += 1;
  }
  return ordered;
}

export function typeParameterNameList(typeParameters: readonly TypeParameter[]): string[] {
  const names: string[] = [];
  for (const typeParameter of typeParameters) {
    names.push(typeParameter.name.name);
  }
  return names;
}

export function constTypeParameterNameSet(typeParameters: readonly TypeParameter[]): ReadonlySet<string> | undefined {
  const names: string[] = [];
  for (const typeParameter of typeParameters) {
    if (typeParameter.isConst === true) names.push(typeParameter.name.name);
  }
  return names.length > 0 ? new Set(names) : undefined;
}
