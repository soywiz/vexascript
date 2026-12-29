import { CompletionItemKind } from "./completionModel";
import type { TypeAliasCompletionMember } from "./completionModel";
import { parseMappedTypeMemberText, parseObjectTypeAnnotation, splitIndexedAccessTypeName, findMatchingTypeDelimiter, findTopLevelTypeCharacter, parseTypeNameShape, splitTopLevelDelimitedTypeText, splitTopLevelTypeText, stripEnclosingTypeParens, substituteTypeNameText } from "compiler/analysis/typeNames";
import type { TypeAliasStatement } from "compiler/syntax/ast";

export function typeAliasSubstitutions(
  typeAlias: TypeAliasStatement,
  objectTypeName: string
): Map<string, string> {
  const substitutions = new Map<string, string>();
  const parsedObjectType = parseTypeNameShape(objectTypeName);
  const declaredTypeParameters = typeAlias.typeParameters ?? [];
  for (let i = 0; i < declaredTypeParameters.length; i += 1) {
    const parameterName = declaredTypeParameters[i]?.name.name;
    if (!parameterName) {
      continue;
    }
    substitutions.set(parameterName, parsedObjectType.typeArguments[i] ?? parameterName);
  }
  return substitutions;
}

function isCallableTypeText(typeText: string): boolean {
  return splitTopLevelTypeText(typeText, "|").some((part) => {
    const trimmedPart = stripEnclosingTypeParens(part.trim());
    const parameterStart = findTopLevelTypeCharacter(trimmedPart, "(");
    if (parameterStart !== 0) {
      return false;
    }
    const parameterEnd = findMatchingTypeDelimiter(trimmedPart, parameterStart, "(", ")");
    if (parameterEnd < 0) {
      return false;
    }
    return trimmedPart.indexOf("=>", parameterEnd) >= 0;
  });
}

export function parseObjectTypeTextMembers(
  objectTypeText: string,
  substitutions: Map<string, string> = new Map()
): TypeAliasCompletionMember[] {
  const targetTypeText = stripEnclosingTypeParens(objectTypeText.trim());
  const intersectionParts = splitTopLevelTypeText(targetTypeText, "&")
    .map((part) => stripEnclosingTypeParens(part.trim()))
    .filter((part) => part.length > 0);
  if (intersectionParts.length > 1) {
    const members = new Map<string, TypeAliasCompletionMember>();
    for (const part of intersectionParts) {
      for (const member of parseObjectTypeTextMembers(part, substitutions)) {
        members.set(member.name, member);
      }
    }
    return [...members.values()];
  }
  if (!targetTypeText.startsWith("{") || !targetTypeText.endsWith("}")) {
    return [];
  }

  const body = targetTypeText.slice(1, -1).trim();
  if (body.length === 0) {
    return [];
  }

  const members: TypeAliasCompletionMember[] = [];

  for (const entry of splitTopLevelDelimitedTypeText(body, new Set([",", ";"]))) {
    const trimmedEntry = entry.trim();
    if (trimmedEntry.length === 0) {
      continue;
    }

    const methodOpenParen = findTopLevelTypeCharacter(trimmedEntry, "(");
    const propertyColon = findTopLevelTypeCharacter(trimmedEntry, ":");
    if (methodOpenParen >= 0 && (propertyColon < 0 || methodOpenParen < propertyColon)) {
      const closeParen = findMatchingTypeDelimiter(trimmedEntry, methodOpenParen, "(", ")");
      const arrowIndex = closeParen >= 0 ? trimmedEntry.indexOf("=>", closeParen) : -1;
      if (closeParen < 0 || arrowIndex < 0) {
        continue;
      }
      const name = trimmedEntry.slice(0, methodOpenParen).trim()
        .replace(/^readonly\s+/, "")
        .replace(/\?$/, "");
      if (!name || name.startsWith("[")) {
        continue;
      }
      members.push({
        name,
        kind: CompletionItemKind.Method,
        detail: `Type alias method: ${substituteTypeNameText(trimmedEntry.slice(methodOpenParen).trim(), substitutions)}`
      });
      continue;
    }

    if (propertyColon < 0) {
      continue;
    }
    const name = trimmedEntry.slice(0, propertyColon).trim()
      .replace(/^readonly\s+/, "")
      .replace(/\?$/, "");
    if (!name || name.startsWith("[")) {
      continue;
    }
    const propertyTypeText = substituteTypeNameText(trimmedEntry.slice(propertyColon + 1).trim(), substitutions);
    const callable = isCallableTypeText(propertyTypeText);
    const optional = trimmedEntry.slice(0, propertyColon).trimEnd().endsWith("?");
    let detail = propertyTypeText;
    if (optional && !callable && !propertyTypeText.endsWith("?")) {
      const parts = splitTopLevelTypeText(propertyTypeText, "|");
      if (!parts.some((part) => part.trim() === "undefined")) {
        detail += parts.length === 1 ? "?" : " | undefined";
      }
    }
    members.push({
      name,
      kind: callable ? CompletionItemKind.Method : CompletionItemKind.Field,
      detail: `${callable ? "Type alias method" : "Type alias property"}: ${detail}`
    });
  }

  return members;
}

// Keep the source of a homomorphic projection visible. Resolving a
// generic builder to a structural type can erase its arguments or expand
// an entire table for every column.
export function projectedRecordName(body: string, substitutions: ReadonlyMap<string, string>): string | undefined {
  const mapped = parseMappedTypeMemberText(body);
  if (!mapped || mapped.keyRemapText || mapped.optionalModifier) return undefined;
  const indexed = splitIndexedAccessTypeName(mapped.valueTypeText);
  if (!indexed || indexed.indexTypeName !== mapped.keyParameterName ||
      mapped.keySourceText !== "keyof " + indexed.objectTypeName) return undefined;
  const source = splitIndexedAccessTypeName(indexed.objectTypeName);
  if (!source) return undefined;
  const argument = substitutions.get(source.objectTypeName);
  if (!argument) return undefined;
  const property = parseObjectTypeAnnotation(argument)?.find((member) => JSON.stringify(member.name) === source.indexTypeName);
  if (!property || !parseTypeNameShape(property.typeName).typeArguments.length) return undefined;
  return property.typeName;
}

export function parseTypeAliasObjectMembers(
  typeAlias: TypeAliasStatement,
  objectTypeName: string
): TypeAliasCompletionMember[] {
  return parseObjectTypeTextMembers(
    typeAlias.targetType.name,
    typeAliasSubstitutions(typeAlias, objectTypeName)
  );
}
