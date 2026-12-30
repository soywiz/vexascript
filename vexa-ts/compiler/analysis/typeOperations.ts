/**
 * Pure type-manipulation helpers. All functions are stateless and depend only
 * on their parameters plus the shared AnalysisType algebra.
 */
import {
  type AnalysisType, NamedType, UnionType, LiteralType, BuiltinType, UNKNOWN_TYPE, builtinType,
  isSameType, literalType, typeComparisonBucketKey, unionType
} from "./types";
import { isNullishType } from "./typeClassifiers";
import { TokenizeError, tokenize } from "compiler/lexer/tokenizer";

/** Builds a deduplicated union from a list of types, collapsing singletons. */
export function combineTypes(types: AnalysisType[]): AnalysisType {
  const uniqueTypes: AnalysisType[] = [];
  const seenByIdentity = new Set<AnalysisType>();
  const candidatesByKey = new Map<string, AnalysisType[]>();
  for (const type of types) {
    if (seenByIdentity.has(type)) {
      continue;
    }
    seenByIdentity.add(type);
    const key = typeComparisonBucketKey(type);
    const candidates = candidatesByKey.get(key) ?? [];
    if (!candidates.some((existing) => isSameType(existing, type))) {
      candidates.push(type);
      candidatesByKey.set(key, candidates);
      uniqueTypes.push(type);
    }
  }
  if (uniqueTypes.length === 0) {
    return builtinType("void");
  }
  if (uniqueTypes.length === 1) {
    return uniqueTypes[0]!;
  }
  return unionType(uniqueTypes);
}

/** Extracts `T` from `Promise<T>`, or returns null for non-Promise types. */
export function unwrapPromiseType(type: AnalysisType): AnalysisType | null {
  if (!(type instanceof NamedType) || type.name !== "Promise") {
    return null;
  }
  return type.typeArguments?.[0] ?? UNKNOWN_TYPE;
}

/** Returns true when the type is a union that contains at least one null or undefined member. */
export function hasNullishUnionMember(type: AnalysisType): boolean {
  // An optional property of type any still reads as any.
  return type instanceof UnionType && type.types.some((member) => isNullishType(member)) &&
    !type.types.some((member) => member instanceof BuiltinType && member.name === "any");
}

/** Strips null and undefined members from a union type, collapsing the result. */
export function removeNullishFromType(type: AnalysisType): AnalysisType {
  if (!(type instanceof UnionType)) {
    return type;
  }
  const nonNullishTypes = type.types.filter((member) => !isNullishType(member));
  if (nonNullishTypes.length === 0) {
    return UNKNOWN_TYPE;
  }
  return nonNullishTypes.length === 1 ? nonNullishTypes[0]! : unionType(nonNullishTypes);
}

/**
 * Parses a literal type name (`"str"`, `'str'`, `true`, `false`, or a numeric
 * literal) into its corresponding AnalysisType. Returns null for all other names.
 */
export function resolveLiteralTypeName(typeName: string): AnalysisType | null {
  if (isQuotedLiteralTypeName(typeName)) {
    if (!typeName.includes("\\")) {
      return literalType("string", typeName.slice(1, -1));
    }
    try {
      // The annotation keeps the source spelling. Compare its decoded value
      // with the same string the lexer gives to a literal expression.
      return literalType("string", tokenize(typeName)[0]!.value);
    } catch (error) {
      if (error instanceof TokenizeError) return null;
      throw error;
    }
  }
  if (typeName === "true") {
    return literalType("boolean", true);
  }
  if (typeName === "false") {
    return literalType("boolean", false);
  }
  if (isDecimalLiteralTypeName(typeName)) {
    return literalType("number", Number(typeName));
  }
  return null;
}

function isQuotedLiteralTypeName(typeName: string): boolean {
  if (typeName.length < 2) return false;
  const quote = typeName[0];
  if ((quote !== '"' && quote !== "'") || typeName[typeName.length - 1] !== quote) return false;

  for (let index = 1; index < typeName.length - 1; index += 1) {
    const character = typeName[index];
    if (character === "\\") {
      if (index + 1 >= typeName.length - 1) return false;
      index += 1;
    } else if (character === quote) {
      return false;
    }
  }
  return true;
}

function isDecimalLiteralTypeName(typeName: string): boolean {
  let index = typeName.startsWith("-") ? 1 : 0;
  const integerStart = index;
  while (index < typeName.length && isAsciiDigit(typeName.charCodeAt(index))) index += 1;
  if (index === integerStart) return false;

  if (typeName[index] === ".") {
    index += 1;
    const fractionalStart = index;
    while (index < typeName.length && isAsciiDigit(typeName.charCodeAt(index))) index += 1;
    if (index === fractionalStart) return false;
  }

  if (typeName[index] === "e" || typeName[index] === "E") {
    index += 1;
    if (typeName[index] === "+" || typeName[index] === "-") index += 1;
    const exponentStart = index;
    while (index < typeName.length && isAsciiDigit(typeName.charCodeAt(index))) index += 1;
    if (index === exponentStart) return false;
  }

  return index === typeName.length;
}

function isAsciiDigit(character: number): boolean {
  return character >= 48 && character <= 57;
}

/** Widen a literal value type to its underlying primitive for array element inference. */
export function widenForArrayElement(type: AnalysisType): AnalysisType {
  if (type instanceof LiteralType) {
    if (type.base === "string") {
      return builtinType("string");
    }
    if (type.base === "boolean") {
      return builtinType("boolean");
    }
    return builtinType("number");
  }
  return type;
}
