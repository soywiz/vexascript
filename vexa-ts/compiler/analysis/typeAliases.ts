import { TypeAliasStatement } from "compiler/syntax/ast";
import {
  type AnalysisType, ArrayType, BuiltinType, FunctionType, LiteralType, NamedType, TupleType, UnionType,
  IntersectionType, UNKNOWN_TYPE, builtinType, intersectionType, isUnknownType, namedTypeArgument,
  objectType, typeToString
} from "./types";
import { parseConditionalTypeText, parseTemplateLiteralTypeText, splitTopLevelTypeText, stripEnclosingTypeParens, escapeRegexText } from "./typeNames";
import { combineTypes } from "./typeOperations";
import { isEmptyObjectType } from "./typeClassifiers";
import { nonNullableType } from "./typeUtilities";

export function identityTypeParameterInConditionalTypeText(
  typeText: string,
  typeParameters: ReadonlySet<string>,
  depth: number = 0
): string | undefined {
  const trimmedTypeText = stripEnclosingTypeParens(typeText.trim());
  if (typeParameters.has(trimmedTypeText)) {
    return trimmedTypeText;
  }
  if (depth >= 8) {
    return undefined;
  }
  const conditional = parseConditionalTypeText(trimmedTypeText);
  return conditional
    ? identityTypeParameterInConditionalTypeText(conditional.trueTypeText, typeParameters, depth + 1)
      ?? identityTypeParameterInConditionalTypeText(conditional.falseTypeText, typeParameters, depth + 1)
    : undefined;
}

export function intersectionWithNonNullishObjectIdentity(
  types: AnalysisType[], isParameter?: (name: string) => boolean
): AnalysisType {
  if (types.length === 2) {
    const [left, right] = types;
    if (left instanceof LiteralType && right instanceof BuiltinType && left.base === right.name) return left;
    if (right instanceof LiteralType && left instanceof BuiltinType && right.base === left.name) return right;
  }
  const hasEmptyTypeLiteral = types.some(isEmptyObjectType);
  // T & {} must survive until T is bound, or substitution reintroduces null.
  if (hasEmptyTypeLiteral && isParameter && types.some((type) => type instanceof NamedType && isParameter(type.name))) {
    return intersectionType(types);
  }
  const meaningfulTypes: AnalysisType[] = [];
  for (const type of types) {
    if (isUnknownType(type)
      || (type instanceof BuiltinType && type.name === "unknown")
      || isEmptyObjectType(type)) {
      continue;
    }
    meaningfulTypes.push(hasEmptyTypeLiteral ? nonNullableType(type) : type);
  }
  if (meaningfulTypes.length === 0) {
    return hasEmptyTypeLiteral ? objectType() : builtinType("unknown");
  }
  return meaningfulTypes.length === 1
    ? meaningfulTypes[0]!
    : intersectionType(meaningfulTypes);
}

export function substitutedComputedTypeAliasTargetText(
  typeAlias: TypeAliasStatement,
  substitutions: Map<string, AnalysisType>
): string | null {
  const targetText = typeAlias.targetType.name.trim();
  const hasStructuralIntersectionMember = splitTopLevelTypeText(targetText, "&").some((part) => {
    const normalizedPart = part.trim();
    return normalizedPart.startsWith("{") && normalizedPart.replace(/\s/g, "") !== "{}";
  });
  if (hasStructuralIntersectionMember) {
    return null;
  }
  if (substitutions.size && targetText.startsWith("`") && targetText.endsWith("`")) {
    return substituteTypeParametersInComputedName(targetText, substitutions);
  }
  const hasComputedTypeParameterTarget = (typeAlias.typeParameters ?? []).some((parameter) => {
    const escapedName = escapeRegexText(parameter.name.name);
    return new RegExp(`(?:\\bkeyof\\s+${escapedName}\\b|\\b${escapedName}\\s*\\[)`).test(
      targetText
    );
  });
  return hasComputedTypeParameterTarget
    ? substituteTypeParametersInComputedName(targetText, substitutions)
    : null;
}

export function distributiveConditionalSourceType(
  checkTypeText: string,
  substitutions: Map<string, AnalysisType>
): AnalysisType | null {
  if (!/^[A-Za-z_$][\w$]*$/.test(checkTypeText)) {
    return null;
  }
  return substitutions.get(checkTypeText) ?? null;
}

export function arrayElementTypeForInferPattern(sourceType: AnalysisType): AnalysisType | null {
  if (sourceType instanceof ArrayType) {
    return sourceType.elementType;
  }
  if (sourceType instanceof TupleType) {
    return sourceType.elements.length === 1 ? sourceType.elements[0]! : combineTypes(sourceType.elements);
  }
  if (sourceType instanceof NamedType && (sourceType.name === "Array" || sourceType.name === "ReadonlyArray")) {
    return namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE;
  }
  return null;
}

export function genericInferTypeArgument(sourceType: AnalysisType, genericName: string): AnalysisType | null {
  if (sourceType instanceof ArrayType && (genericName === "Array" || genericName === "ReadonlyArray")) {
    return sourceType.elementType;
  }
  if (sourceType instanceof TupleType && (genericName === "Array" || genericName === "ReadonlyArray")) {
    return sourceType.elements.length === 1 ? sourceType.elements[0]! : combineTypes(sourceType.elements);
  }
  if (!(sourceType instanceof NamedType) || sourceType.name !== genericName) {
    return null;
  }
  return namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE;
}

export function expandAliasProperties(
  source: ReadonlyMap<string, AnalysisType> | undefined,
  transform: (type: AnalysisType) => AnalysisType
): ReadonlyMap<string, AnalysisType> | undefined {
  if (!source) return undefined;
  let expanded: Map<string, AnalysisType> | undefined;
  for (const [name, type] of source) {
    const result = transform(type);
    if (result === type) continue;
    expanded ??= new Map(source);
    expanded.set(name, result);
  }
  return expanded ?? source;
}

export function substituteTypeParametersInComputedName(
  typeName: string,
  substitutions: Map<string, AnalysisType>
): string {
  if (!substitutions.size) return typeName;
  const template = typeName.startsWith("`") ? parseTemplateLiteralTypeText(typeName) : null;
  if (template) {
    return "`" + template.map(part => part.kind === "text"
      ? part.value
      : "${" + substituteTypeParametersInComputedName(part.value, substitutions) + "}"
    ).join("") + "`";
  }
  // Replace each original identifier once, preserving quoted literal types.
  // For Pair<B, number>, replacing A with B must not rewrite that B again.
  return typeName.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_$][\w$]*/g, (name) => {
    const substitution = substitutions.get(name);
    if (!substitution) return name;
    const text = typeToString(substitution);
    return substitution instanceof UnionType
      || substitution instanceof IntersectionType
      || substitution instanceof FunctionType
      ? `(${text})`
      : text;
  });
}
