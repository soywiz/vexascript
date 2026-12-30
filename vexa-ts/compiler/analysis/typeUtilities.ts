import {
  type AnalysisType, BuiltinType, FunctionType, NamedType, TupleType, UnionType, UNKNOWN_TYPE,
  builtinType, functionType, literalType, namedTypeArgument, objectType, objectTypeWithProperties,
  tupleType, LiteralType
} from "./types";
import { isBuiltinTypeNamed, keepsNonNullish } from "./typeClassifiers";
import { combineTypes } from "./typeOperations";
import { expectedTypeForFunctionParameter } from "./callParameters";

export function utilityType(name: string, typeArguments: AnalysisType[]): AnalysisType | null {
  const argument = typeArguments[0];
  if (!argument) return null;
  switch (name) {
    case "NoInfer":
    case "ThisType":
      return argument;
    case "Awaited":
      return awaitedUtilityType(argument);
    case "NonNullable":
      return nonNullableType(argument);
    case "Record":
      return typeArguments.length >= 2 ? recordUtilityType(argument, typeArguments[1]!) : null;
    case "ReturnType":
    case "Parameters":
    case "ThisParameterType":
    case "OmitThisParameter":
      return functionUtility(name, argument);
    case "Uppercase":
    case "Lowercase":
    case "Capitalize":
    case "Uncapitalize":
      return stringUtility(name, argument);
    default:
      return null;
  }
}

export function nonNullableType(sourceType: AnalysisType): AnalysisType {
  if (isBuiltinTypeNamed(sourceType, "unknown")) return objectType();
  if (!(sourceType instanceof UnionType)) return keepsNonNullish(sourceType) ? sourceType : builtinType("never");
  const members = sourceType.types.filter(keepsNonNullish);
  return members.length === 0 ? builtinType("never") : combineTypes(members);
}

function recordUtilityType(keyType: AnalysisType, valueType: AnalysisType): AnalysisType {
  const properties = new Map<string, AnalysisType>();
  for (const key of stringLiteralKeysFromType(keyType)) properties.set(key, valueType);
  for (const member of keyType instanceof UnionType ? keyType.types : [keyType]) {
    if (member instanceof BuiltinType && (member.name === "string" || member.name === "number" || member.name === "symbol")) {
      properties.set(`[${member.name}]`, valueType);
    }
  }
  return objectTypeWithProperties(properties);
}

export function parameterTypesTuple(signature: FunctionType): TupleType {
  return tupleType(signature.parameters.map((parameter) => expectedTypeForFunctionParameter(parameter)));
}

// Generic substitution, alias expansion and async inference all distribute
// Awaited over unions, including unions inside a promise.
export function awaitedUtilityType(sourceType: AnalysisType, active?: Set<AnalysisType>): AnalysisType {
  if (!(sourceType instanceof UnionType) &&
      !(sourceType instanceof NamedType && (sourceType.name === "Promise" || sourceType.name === "PromiseLike"))) {
    return sourceType;
  }
  const path = active ?? new Set<AnalysisType>();
  if (path.has(sourceType)) return sourceType;
  path.add(sourceType);
  try {
    if (sourceType instanceof UnionType) {
      const members = sourceType.types.map((member) => awaitedUtilityType(member, path));
      return members.every((member, index) => member === sourceType.types[index]) ? sourceType : combineTypes(members);
    }
    return awaitedUtilityType(namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE, path);
  } finally {
    path.delete(sourceType);
  }
}

function distributeUtility(type: UnionType, project: (member: AnalysisType) => AnalysisType | null): AnalysisType | null {
  const members = type.types.map(project).filter((member): member is AnalysisType => member !== null);
  return members.length > 0 ? combineTypes(members) : null;
}

function functionUtility(name: string, type: AnalysisType): AnalysisType | null {
  if (type instanceof UnionType) return distributeUtility(type, (member) => functionUtility(name, member));
  if (!(type instanceof FunctionType)) return name === "ThisParameterType" ? UNKNOWN_TYPE : null;
  if (name === "ReturnType") return type.returnType;
  if (name === "Parameters") return parameterTypesTuple(type);
  const first = type.parameters[0];
  if (name === "ThisParameterType") return first?.name === "this" ? first.type : UNKNOWN_TYPE;
  if (first?.name !== "this") return type;
  return functionType(
    type.parameters.slice(1), type.returnType, type.typeParameters, type.typeParameterConstraints,
    type.typeParameterDefaults, type.assertion, type.constTypeParameters
  );
}

function stringUtility(name: string, type: AnalysisType): AnalysisType | null {
  if (type instanceof UnionType) return distributeUtility(type, (member) => stringUtility(name, member));
  if (isBuiltinTypeNamed(type, "string")) return type;
  if (!(type instanceof LiteralType) || type.base !== "string") return null;
  const value = String(type.value);
  const upper = name === "Uppercase" || name === "Capitalize";
  const firstOnly = name === "Capitalize" || name === "Uncapitalize";
  const text = firstOnly ? value.slice(0, 1) : value;
  return literalType("string", (upper ? text.toUpperCase() : text.toLowerCase()) + value.slice(text.length));
}

export function stringLiteralKeysFromType(type: AnalysisType | null | undefined): string[] {
  if (!type) {
    return [];
  }
  if (type instanceof LiteralType && type.base === "string") {
    return [String(type.value)];
  }
  if (type instanceof UnionType) {
    const keys: string[] = [];
    for (const member of type.types) {
      keys.push(...stringLiteralKeysFromType(member));
    }
    return keys;
  }
  return [];
}
