import { CharacterLiteral, CommaExpression, Expr, FloatLiteral, IntLiteral, NodeKind, StringLiteral } from "compiler/syntax/ast";
import { type AnalysisType, literalType, typeToString, LiteralType } from "./types";
import { stripEnclosingTypeParens } from "./typeNames";
import { propertyTypeFrom } from "./propertyNames";

export function indexedAccessTypeText(indexType: AnalysisType): string {
  if (indexType instanceof LiteralType) {
    if (indexType.base === "string") {
      return JSON.stringify(String(indexType.value));
    }
    return String(indexType.value);
  }
  return typeToString(indexType);
}

export function systemListNameFromTypeQuery(typeQueryText: string): string | null {
  const normalized = stripEnclosingTypeParens(typeQueryText.trim());
  const directMatch = /^typeof\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/.exec(normalized);
  if (directMatch?.[1]) {
    return directMatch[1];
  }
  const importedMatch = /^typeof\s+import\([^)]*\)\.([A-Za-z_$][\w$]*)$/.exec(normalized);
  return importedMatch?.[1] ?? null;
}

export function computedPropertyType(property: Expr, fallback: AnalysisType): AnalysisType {
  if (property instanceof CommaExpression && property.expressions.length > 0) {
    return computedPropertyType(property.expressions[property.expressions.length - 1]!, fallback);
  }
  switch (property.kind) {
    case NodeKind.IntLiteral:
    case NodeKind.CharacterLiteral:
      return literalType("number", (property as IntLiteral | CharacterLiteral).value);
    case NodeKind.FloatLiteral:
      return literalType("number", (property as FloatLiteral).value);
    case NodeKind.StringLiteral:
      return literalType("string", (property as StringLiteral).value);
    default:
      return fallback;
  }
}

export function memberTypeFromProperties(
  properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>,
  propertyName: string
): AnalysisType | null {
  const direct = propertyTypeFrom(properties, propertyName);
  if (direct !== undefined) {
    return direct;
  }

  if (/^\d+$/.test(propertyName)) {
    return propertyTypeFrom(properties, "[number]")
      ?? propertyTypeFrom(properties, "[string]")
      ?? null;
  }

  return propertyTypeFrom(properties, "[string]") ?? null;
}
