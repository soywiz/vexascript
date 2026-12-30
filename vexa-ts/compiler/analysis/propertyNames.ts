/**
 * Pure helpers for normalizing and matching property names, and for looking
 * up property types within object/map shapes. Index-signature names like
 * `[K: string]` are normalized to a canonical `[type]` form so they can be
 * compared regardless of spacing or the bound variable name.
 */
import { Expr, Identifier, StringLiteral } from "compiler/syntax/ast";
import { splitTopLevelDelimitedTypeText, stripEnclosingTypeParens } from "./typeNames";
import { type AnalysisType, BuiltinType, NamedType, UnionType, builtinType, unionType } from "./types";

// ECMAScript private names carry their visibility in the identifier. Keep
// the declared modifier intact for formatting and emission.
export function classMemberAccess(name: string, modifier?: string): string {
  return name.startsWith("#") ? "private" : modifier ?? "public";
}

export function isReadonlyPropertyName(name: string): boolean {
  return name.trim().startsWith("readonly ");
}

export function stripReadonlyPropertyPrefix(name: string): string {
  const trimmed = name.trim();
  return isReadonlyPropertyName(trimmed)
    ? trimmed.slice("readonly ".length).trim()
    : trimmed;
}

export function toReadonlyPropertyName(name: string): string {
  const trimmed = name.trim();
  return isReadonlyPropertyName(trimmed) ? trimmed : `readonly ${trimmed}`;
}

export function normalizeIndexSignaturePropertyName(name: string): string | null {
  const match = /^(?:readonly\s+)?\[\s*[^:]+\s*:\s*(.+)\]$/.exec(name);
  if (!match) {
    return null;
  }
  const indexType = match[1]?.trim().replace(/\s+/g, " ");
  if (!indexType) {
    return null;
  }
  return `[${indexType}]`;
}

export function normalizePropertyName(name: string): string {
  const trimmed = stripReadonlyPropertyPrefix(name);
  const normalizedIndexSignature = normalizeIndexSignaturePropertyName(trimmed);
  if (normalizedIndexSignature) {
    return normalizedIndexSignature;
  }
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function isDynamicPropertyName(propertyName: string): boolean {
  const trimmed = stripReadonlyPropertyPrefix(propertyName);
  return trimmed.startsWith("[") || trimmed.startsWith("readonly [");
}

export function propertyNamesMatch(expectedPropertyName: string, actualPropertyName: string): boolean {
  return normalizePropertyName(expectedPropertyName) === normalizePropertyName(actualPropertyName);
}

export function propertyEntries(
  properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>
): Array<[string, AnalysisType]> {
  if (properties instanceof Map) {
    const propertyMap: ReadonlyMap<string, AnalysisType> = properties;
    const entries: Array<[string, AnalysisType]> = [];
    for (const entry of propertyMap.entries()) entries.push(entry);
    return entries;
  }
  return Object.entries(properties);
}

export function propertyTypeFrom(
  properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>,
  propertyName: string
): AnalysisType | undefined {
  const normalizedPropertyName = normalizePropertyName(propertyName);
  if (properties instanceof Map) {
    const propertyMap: ReadonlyMap<string, AnalysisType> = properties;
    const direct = propertyMap.get(propertyName);
    if (direct !== undefined) {
      return direct;
    }
    const normalized = propertyMap.get(normalizedPropertyName);
    if (normalized !== undefined) {
      return normalized;
    }
    for (const [candidateName, candidateType] of propertyMap.entries()) {
      if (normalizePropertyName(candidateName) === normalizedPropertyName) {
        return candidateType;
      }
    }
    return undefined;
  }
  const propertyRecord = properties as Record<string, AnalysisType>;
  const direct = propertyRecord[propertyName];
  if (direct !== undefined) {
    return direct;
  }
  const normalized = propertyRecord[normalizedPropertyName];
  if (normalized !== undefined) {
    return normalized;
  }
  for (const [candidateName, candidateType] of Object.entries(propertyRecord)) {
    if (normalizePropertyName(candidateName) === normalizedPropertyName) {
      return candidateType;
    }
  }
  return undefined;
}

export function propertyTypeAllowsUndefined(type: AnalysisType): boolean {
  if (type instanceof BuiltinType) {
    return type.name === "undefined" || type.name === "any" || type.name === "unknown";
  }
  if (type instanceof NamedType) {
    return type.name === "undefined" || type.name === "any" || type.name === "unknown";
  }
  if (type instanceof UnionType) {
    for (const rawMember of type.types) {
      const member = rawMember as AnalysisType;
      if (propertyTypeAllowsUndefined(member)) return true;
    }
    return false;
  }
  return false;
}

export function propertyTypeWithoutUndefined(type: AnalysisType): AnalysisType | null {
  if (!(type instanceof UnionType)) {
    return null;
  }
  const definedMembers: AnalysisType[] = [];
  for (const rawMember of type.types) {
    const member = rawMember as AnalysisType;
    if (!(
      (member instanceof BuiltinType || member instanceof NamedType)
      && member.name === "undefined"
    )) definedMembers.push(member);
  }
  if (definedMembers.length === 0 || definedMembers.length === type.types.length) {
    return null;
  }
  return definedMembers.length === 1 ? definedMembers[0]! : unionType(definedMembers);
}

export function objectTypeTextHasDynamicProperties(typeName: string): boolean {
  const trimmed = stripEnclosingTypeParens(typeName);
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return false;
  }
  const body = trimmed.slice(1, -1).trim();
  if (body.length === 0) {
    return false;
  }
  return splitTopLevelDelimitedTypeText(body, new Set([",", ";"])).some((part) => {
    const member = part.trim();
    return member.startsWith("[") || member.startsWith("readonly [");
  });
}

export function objectPropertiesHaveDynamicKeys(
  properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>
): boolean {
  return propertyEntries(properties).some(([propertyName]) => {
    const trimmed = propertyName.trim();
    return trimmed.startsWith("[") || trimmed.startsWith("readonly [");
  });
}

export function staticComputedPropertyName(propertyExpression: Expr): string | null {
  if (propertyExpression instanceof StringLiteral) {
    return (propertyExpression as StringLiteral).value;
  }
  if (propertyExpression instanceof Identifier) {
    return (propertyExpression as Identifier).name;
  }
  return null;
}

export function propertyTypeWithUndefined(type: AnalysisType): AnalysisType {
  return propertyTypeAllowsUndefined(type) ? type : unionType([type, builtinType("undefined")]);
}
