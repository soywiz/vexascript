import { FloatLiteral, Identifier, ImportStatement, InterfaceStatement, IntLiteral, ObjectLiteral, ObjectProperty, StringLiteral } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type {
  CompletionItem
} from "vscode-languageserver/node.js";
import type { Hover } from "vscode-languageserver/node.js";
import type { Location } from "vscode-languageserver/node.js";

import { LiteralType, NamedType, namedType, typeToString, type AnalysisType } from "compiler/analysis/types";
import { isDynamicPropertyName, propertyTypeWithoutUndefined } from "compiler/analysis/propertyNames";
import { baseTypeName, findMatchingTypeDelimiter, findTopLevelTypeCharacter, parseTypeNameShape, splitTopLevelDelimitedTypeText, splitTopLevelTypeText, stripEnclosingTypeParens } from "compiler/analysis/typeNames";
import { Analysis } from "compiler/analysis/Analysis";
import { objectValueChoices } from "compiler/analysis/literalCompletions";
import { literalQuoteAt, quotedLiteralContent } from "./literalCompletion";
import { walkAst } from "compiler/syntax/traversal";
import {
  createClassResolverCache,
  type ResolvedFunctionSignature,
  resolveCallableSignature,
  resolveClassMemberDeclaration,
  resolveClassMember,
  resolveClassMemberNames,
  resolveClassStatementAcrossFiles,
  resolveConstructorSignature,
  resolveInterfaceMemberDeclaration,
  resolveInterfaceMember,
  resolveInterfaceMemberNames,
  resolveInterfaceStatementAcrossFiles
} from "./classResolver";
import type { CompletionRequestOptions } from "./completionModel";
import { CompletionCommand, CompletionItemKind, classResolverOptionsFromCompletionOptions } from "./completionModel";
import type { ResolveContext } from "./crossFileContext";
import { resolveDeclaredMemberDefinitionAcrossFiles } from "./crossFileDeclaredMemberDefinition";
import { findArgumentCompletionContext, type ArgumentCompletionContext } from "./argumentCompletion";
import { pathToUri, uriToFilePath } from "./importFixes";
import {
  classMemberDeclarationRangeByName,
  fallbackInterfaceMemberRangeInFile,
  fallbackTypeAliasMemberRangeInFile,
  resolveTypeAliasDefinitionAcrossFiles
} from "./crossFileTypeResolution";
import { formatFunctionTypeLabel } from "./functionTypeDisplay";
import { containsPosition, nodeRange } from "./ranges";
import { findNodeModuleMemberLocation, findNodeModuleStructuralMemberLocation } from "./nodeModulesTypings";
import { createTypedHoverContents } from "./navigation";

interface ObjectLiteralContext {
  argument: ArgumentCompletionContext | null;
  expectedType: AnalysisType | null;
  properties: ReadonlyMap<string, AnalysisType> | null;
  objectLiteral: ObjectLiteral;
}

interface ObjectLiteralCompletionContext extends ObjectLiteralContext {
  usedPropertyNames: Set<string>;
}

interface ObjectLiteralPropertyContext {
  completionContext: ObjectLiteralContext;
  propertyName: string;
  property: ObjectProperty;
}

interface ObjectLiteralMemberInfo {
  name: string;
  typeName: string;
}

interface ResolvedObjectLiteralShape {
  members: ObjectLiteralMemberInfo[];
  allowsAdditionalProperties: boolean;
}

function shapeFromContextualProperties(
  properties: ReadonlyMap<string, AnalysisType>
): ResolvedObjectLiteralShape {
  return {
    members: [...properties]
      .filter(([name]) => !isDynamicPropertyName(name))
      .map(([name, type]) => ({
        name,
        typeName: typeToString(propertyTypeWithoutUndefined(type) ?? type)
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
    allowsAdditionalProperties: [...properties.keys()].some(isDynamicPropertyName)
  };
}

function formatResolvedFunctionSignature(signature: ResolvedFunctionSignature): string {
  return formatFunctionTypeLabel(signature.parameters, signature.returnTypeName);
}

function staticObjectPropertyName(property: ObjectProperty): string | null {
  if (property.computed) {
    return null;
  }
  if (property.key instanceof Identifier) {
    return (property.key as Identifier).name;
  }
  if (property.key instanceof StringLiteral) {
    return (property.key as StringLiteral).value;
  }
  if (property.key instanceof IntLiteral || property.key instanceof FloatLiteral) {
    return String((property.key as IntLiteral | FloatLiteral).value);
  }
  return null;
}

function findObjectLiteralCompletionContext(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number
): ObjectLiteralCompletionContext | null {
  const baseContext = findInnermostObjectLiteralCompletionContext(ast, analysis, line, character);
  if (!baseContext) {
    return null;
  }

  const { objectLiteral } = baseContext;
  const position = { line, character };
  const usedPropertyNames = new Set<string>();
  let activePropertyName: string | null = null;
  for (const property of objectLiteral.properties) {
    if (!(property instanceof ObjectProperty)) {
      continue;
    }
    const objectProperty = property as ObjectProperty;
    const propertyName = staticObjectPropertyName(objectProperty);
    const keyRange = nodeRange(objectProperty.key);
    const valueRange = nodeRange(objectProperty.value);
    const cursorInKey = keyRange ? containsPosition(keyRange, position) : false;
    const cursorInValue = valueRange ? containsPosition(valueRange, position) : false;
    if (cursorInValue && !cursorInKey) {
      return null;
    }
    if (cursorInKey && propertyName) {
      activePropertyName = propertyName;
    }
    if (propertyName) {
      usedPropertyNames.add(propertyName);
    }
  }

  if (activePropertyName) {
    usedPropertyNames.delete(activePropertyName);
  }

  return { ...baseContext, usedPropertyNames };
}

function findInnermostObjectLiteralCompletionContext(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number
): ObjectLiteralContext | null {
  const position = { line, character };
  let best: ObjectLiteral | null = null;
  let bestSize = Number.POSITIVE_INFINITY;
  walkAst(ast, (node) => {
    if (node instanceof ObjectLiteral) {
      const objectLiteral = node as ObjectLiteral;
      const range = nodeRange(objectLiteral);
      if (range && containsPosition(range, position)) {
        const size =
          (range.end.line - range.start.line) * 100000 +
          (range.end.character - range.start.character);
        if (size <= bestSize) {
          best = objectLiteral;
          bestSize = size;
        }
      }
    }
  });

  const objectLiteral = best as ObjectLiteral | null;
  if (!objectLiteral) {
    return null;
  }
  const properties = analysis.getContextualObjectLiteralProperties(objectLiteral);
  const argument = findArgumentCompletionContext(ast, line, character);
  if (argument) {
    const start = nodeRange(argument.callee)?.start;
    const selected = start && analysis.getSelectedCallResolutionAt(start.line, start.character);
    const expectedType = selected?.overload.parameters[argument.argumentIndex]?.type ?? null;
    // A scoped interface needs the checker's field map. Looking up its
    // printed name can merge unrelated modules. For other call signatures
    // preserve the declared spelling, optionality and alias source file.
    const scoped = expectedType instanceof NamedType && expectedType.interfaceDeclaration;
    return { argument, expectedType, objectLiteral, properties: scoped ? properties : null };
  }
  const expectedType = analysis.getJsxAttributeExpectedTypeAt(line, character);
  return properties || expectedType ? { argument: null, expectedType, objectLiteral, properties } : null;
}

function positionToOffset(text: string, line: number, character: number): number {
  if (line <= 0) {
    return Math.max(0, Math.min(character, text.length));
  }
  let offset = 0;
  let currentLine = 0;
  while (currentLine < line && offset < text.length) {
    const newlineIndex = text.indexOf("\n", offset);
    if (newlineIndex < 0) {
      return text.length;
    }
    offset = newlineIndex + 1;
    currentLine += 1;
  }
  return Math.max(0, Math.min(offset + character, text.length));
}

function cursorLooksLikeMissingObjectPropertyValue(
  text: string,
  property: ObjectProperty,
  line: number,
  character: number
): boolean {
  const propertyRange = nodeRange(property);
  const keyRange = nodeRange(property.key);
  if (!propertyRange || !keyRange) {
    return false;
  }

  const cursorOffset = positionToOffset(text, line, character);
  const keyEndOffset = positionToOffset(text, keyRange.end.line, keyRange.end.character);
  const propertyEndOffset = positionToOffset(text, propertyRange.end.line, propertyRange.end.character);
  if (cursorOffset < keyEndOffset || cursorOffset > propertyEndOffset) {
    return false;
  }

  const betweenKeyAndCursor = text.slice(keyEndOffset, cursorOffset);
  return betweenKeyAndCursor.includes(":") && /^[\s:]*$/u.test(betweenKeyAndCursor);
}

function contextualObjectProperty(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  target: "key" | "value" = "key",
  text?: string
): ObjectLiteralPropertyContext | null {
  const position = { line, character };
  const completionContext = findInnermostObjectLiteralCompletionContext(ast, analysis, line, character)
    ?? (target === "value" && character > 0
      ? findInnermostObjectLiteralCompletionContext(ast, analysis, line, character - 1)
      : null);
  if (!completionContext) return null;

  for (const candidate of completionContext.objectLiteral.properties) {
    if (!(candidate instanceof ObjectProperty)) continue;
    const property = candidate as ObjectProperty;
    // A shorthand identifier is a read of the local value.
    if (property.shorthand) continue;
    const propertyName = staticObjectPropertyName(property);
    if (!propertyName) continue;
    const keyRange = nodeRange(property.key);
    const inKey = keyRange && containsPosition(keyRange, position);
    if (target === "key") {
      if (!inKey) continue;
    } else {
      if (inKey) continue;
      const valueRange = nodeRange(property.value);
      const inValue = valueRange && containsPosition(valueRange, position);
      if (!inValue && !(text && cursorLooksLikeMissingObjectPropertyValue(text, property, line, character))) {
        continue;
      }
    }
    return { completionContext, propertyName, property };
  }
  return null;
}

function parseObjectTypeMembers(typeName: string): ResolvedObjectLiteralShape | null {
  const trimmed = stripEnclosingTypeParens(typeName);
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  const body = trimmed.slice(1, -1).trim();
  if (body.length === 0) {
    return { members: [], allowsAdditionalProperties: false };
  }

  const members: ObjectLiteralMemberInfo[] = [];
  let allowsAdditionalProperties = false;
  for (const part of splitTopLevelDelimitedTypeText(body, new Set([",", ";"]))) {
    const trimmedPart = part.trim();
    if (trimmedPart.length === 0) {
      continue;
    }
    if (trimmedPart.startsWith("[") || trimmedPart.startsWith("readonly [")) {
      allowsAdditionalProperties = true;
      continue;
    }

    const colonIndex = findTopLevelTypeCharacter(trimmedPart, ":");
    const signatureParenIndex = trimmedPart.indexOf("(");
    if (signatureParenIndex > 0 && (colonIndex < 0 || signatureParenIndex < colonIndex)) {
      const closeParenIndex = findMatchingTypeDelimiter(trimmedPart, signatureParenIndex, "(", ")");
      if (closeParenIndex >= 0) {
        const returnTypeSeparator = trimmedPart.slice(closeParenIndex + 1).trimStart();
        if (returnTypeSeparator.startsWith(":")) {
          let name = trimmedPart.slice(0, signatureParenIndex).trim();
          if (name.startsWith("readonly ")) {
            name = name.slice("readonly ".length).trim();
          }
          if (name.endsWith("?")) {
            name = name.slice(0, -1).trim();
          }
          const parameterText = trimmedPart.slice(signatureParenIndex, closeParenIndex + 1);
          const returnTypeName = returnTypeSeparator.slice(1).trim();
          members.push({ name, typeName: `${parameterText} => ${returnTypeName}` });
          continue;
        }
      }
    }

    if (colonIndex < 0) {
      continue;
    }

    let name = trimmedPart.slice(0, colonIndex).trim();
    const propertyType = trimmedPart.slice(colonIndex + 1).trim();
    if (name.startsWith("readonly ")) {
      name = name.slice("readonly ".length).trim();
    }
    if (name.endsWith("?")) {
      name = name.slice(0, -1).trim();
    }
    if ((name.startsWith("\"") && name.endsWith("\"")) || (name.startsWith("'") && name.endsWith("'"))) {
      name = name.slice(1, -1);
    }
    members.push({ name, typeName: propertyType || "unknown" });
  }

  return { members, allowsAdditionalProperties };
}

function mergeObjectLiteralShapes(shapes: ResolvedObjectLiteralShape[]): ResolvedObjectLiteralShape {
  const members = new Map<string, ObjectLiteralMemberInfo>();
  let allowsAdditionalProperties = false;
  for (const shape of shapes) {
    allowsAdditionalProperties ||= shape.allowsAdditionalProperties;
    for (const member of shape.members) {
      if (!members.has(member.name)) {
        members.set(member.name, member);
      }
    }
  }
  return {
    members: [...members.values()].sort((left, right) => left.name.localeCompare(right.name)),
    allowsAdditionalProperties
  };
}

async function resolveObjectLiteralShape(
  typeName: string,
  ast: Program,
  analysis: Analysis,
  options: CompletionRequestOptions,
  cache = createClassResolverCache(),
  visited = new Set<string>()
): Promise<ResolvedObjectLiteralShape | null> {
  const trimmed = unwrapOptionalTypeText(typeName);
  if (trimmed.length === 0) {
    return null;
  }
  if (visited.has(trimmed)) {
    return null;
  }
  visited.add(trimmed);

  if (trimmed === "any" || trimmed === "unknown" || trimmed === "object") {
    return { members: [], allowsAdditionalProperties: true };
  }

  const unionMembers = splitTopLevelTypeText(trimmed, "|");
  if (unionMembers.length > 1) {
    const shapes = (await Promise.all(
      unionMembers.map((member) => resolveObjectLiteralShape(member, ast, analysis, options, cache, visited))
    )).filter((shape): shape is ResolvedObjectLiteralShape => shape !== null);
    return shapes.length > 0 ? mergeObjectLiteralShapes(shapes) : null;
  }

  const intersectionMembers = splitTopLevelTypeText(trimmed, "&");
  if (intersectionMembers.length > 1) {
    const shapes = (await Promise.all(
      intersectionMembers.map((member) => resolveObjectLiteralShape(member, ast, analysis, options, cache, visited))
    )).filter((shape): shape is ResolvedObjectLiteralShape => shape !== null);
    return shapes.length > 0 ? mergeObjectLiteralShapes(shapes) : null;
  }

  const objectShape = parseObjectTypeMembers(trimmed);
  if (objectShape) {
    return objectShape;
  }

  const parsedType = parseTypeNameShape(trimmed);
  if (
    (parsedType.baseName === "Partial" || parsedType.baseName === "Readonly" || parsedType.baseName === "Required")
    && parsedType.typeArguments.length === 1
  ) {
    return resolveObjectLiteralShape(parsedType.typeArguments[0]!, ast, analysis, options, cache, visited);
  }

  const resolverOptions = classResolverOptionsFromCompletionOptions(options);
  const interfaceResolution = await resolveInterfaceStatementAcrossFiles(
    ast,
    baseTypeName(trimmed),
    resolverOptions,
    cache
  );
  if (interfaceResolution) {
    const names = await resolveInterfaceMemberNames(interfaceResolution.interfaceStatement, trimmed, {
      ast,
      analysis,
      options: resolverOptions,
      cache
    });
    const members: ObjectLiteralMemberInfo[] = [];
    for (const name of names) {
      const member = await resolveInterfaceMember(interfaceResolution.interfaceStatement, name, trimmed, {
        ast,
        analysis,
        options: resolverOptions,
        cache
      });
      members.push({
        name,
        typeName: member?.signature
          ? formatResolvedFunctionSignature(member.signature)
          : member?.typeName ?? "unknown"
      });
    }
    return { members: members.sort((left, right) => left.name.localeCompare(right.name)), allowsAdditionalProperties: false };
  }

  const classResolution = await resolveClassStatementAcrossFiles(
    ast,
    baseTypeName(trimmed),
    resolverOptions,
    cache
  );
  if (classResolution) {
    const names = await resolveClassMemberNames(classResolution.classStatement, trimmed, {
      ast,
      analysis,
      options: resolverOptions,
      cache
    });
    const members: ObjectLiteralMemberInfo[] = [];
    for (const name of names) {
      const member = await resolveClassMember(classResolution.classStatement, name, trimmed, {
        ast,
        analysis,
        options: resolverOptions,
        cache
      });
      members.push({
        name,
        typeName: member?.signature
          ? formatResolvedFunctionSignature(member.signature)
          : member?.typeName ?? "unknown"
      });
    }
    return { members: members.sort((left, right) => left.name.localeCompare(right.name)), allowsAdditionalProperties: false };
  }

  return null;
}

async function resolveExpectedArgumentTypeName(
  ast: Program,
  analysis: Analysis,
  context: ObjectLiteralContext,
  options: CompletionRequestOptions,
  preferSelectedResolution = true
): Promise<string | null> {
  const source = context.argument;
  if (!source || (preferSelectedResolution && context.expectedType)) {
    return context.expectedType ? typeToString(context.expectedType) : null;
  }

  const resolverOptions = classResolverOptionsFromCompletionOptions(options);
  if (source.kind === "call") {
    const signature = await resolveCallableSignature(source.callee, analysis, ast, resolverOptions);
    if (signature?.parameters[source.argumentIndex]?.typeName) {
      return signature.parameters[source.argumentIndex]?.typeName ?? null;
    }
    const constructorSignature = await resolveConstructorSignature(source.callee, analysis, ast, resolverOptions);
    return constructorSignature?.parameters[source.argumentIndex]?.typeName ?? null;
  }
  const signature = await resolveConstructorSignature(source.callee, analysis, ast, resolverOptions);
  return signature?.parameters[source.argumentIndex]?.typeName ?? null;
}

function unwrapOptionalTypeText(typeName: string): string {
  const trimmed = typeName.trim();
  if (!trimmed.endsWith("?")) {
    return trimmed;
  }
  return stripEnclosingTypeParens(trimmed.slice(0, -1).trim());
}

async function resolveObjectLiteralPropertyTypeName(
  ast: Program,
  analysis: Analysis,
  context: ObjectLiteralContext,
  propertyName: string,
  options: CompletionRequestOptions
): Promise<ObjectLiteralMemberInfo | null> {
  const contextualPropertyType = context.properties?.get(propertyName);
  if (contextualPropertyType) {
    return {
      name: propertyName,
      typeName: typeToString(propertyTypeWithoutUndefined(contextualPropertyType) ?? contextualPropertyType)
    };
  }
  const expectedTypeName = await resolveExpectedArgumentTypeName(ast, analysis, context, options);
  if (!expectedTypeName) {
    return null;
  }

  const shape = await resolveObjectLiteralShape(expectedTypeName, ast, analysis, options);
  return shape?.members.find((candidate) => candidate.name === propertyName) ?? null;
}

async function resolveImportedNodeModuleObjectLiteralPropertyDefinition(
  context: ResolveContext,
  typeName: string,
  propertyName: string
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  for (const statement of context.session.ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const importStatement = statement as ImportStatement;
    const from = importStatement.from.value;
    if (from.startsWith(".") || from.startsWith("/")) {
      continue;
    }
    const location = await findNodeModuleMemberLocation(
      currentFilePath,
      from,
      typeName,
      propertyName,
      context.vfs ? { vfs: context.vfs } : {}
    );
    if (location) {
      return {
        uri: pathToUri(location.typingsPath),
        range: location.range
      };
    }
  }

  return null;
}

async function resolveImportedNodeModuleStructuralObjectLiteralPropertyDefinition(
  context: ResolveContext,
  propertyName: string
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  for (const statement of context.session.ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const importStatement = statement as ImportStatement;
    const from = importStatement.from.value;
    if (from.startsWith(".") || from.startsWith("/")) {
      continue;
    }
    const location = await findNodeModuleStructuralMemberLocation(
      currentFilePath,
      from,
      propertyName,
      context.vfs ? { vfs: context.vfs } : {}
    );
    if (location) {
      return {
        uri: pathToUri(location.typingsPath),
        range: location.range
      };
    }
  }

  return null;
}

async function resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(
  context: ResolveContext,
  objectTypeName: string,
  propertyName: string
): Promise<Location | null> {
  const trimmed = stripEnclosingTypeParens(objectTypeName);
  if (trimmed.length === 0 || !context.session.ast || !context.session.analysis) {
    return null;
  }

  const unionMembers = splitTopLevelTypeText(trimmed, "|");
  if (unionMembers.length > 1) {
    for (const member of unionMembers) {
      const resolved = await resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(context, member, propertyName);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  const intersectionMembers = splitTopLevelTypeText(trimmed, "&");
  if (intersectionMembers.length > 1) {
    for (const member of intersectionMembers) {
      const resolved = await resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(context, member, propertyName);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return null;
  }

  const parsedType = parseTypeNameShape(trimmed);
  if (
    (parsedType.baseName === "Partial" || parsedType.baseName === "Readonly" || parsedType.baseName === "Required")
    && parsedType.typeArguments.length === 1
  ) {
    return resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(
      context,
      parsedType.typeArguments[0]!,
      propertyName
    );
  }
  const baseName = baseTypeName(trimmed);
  const resolverCache = createClassResolverCache();
  const resolverOptions = {
    uri: context.uri,
    sourceRoots: context.sourceRoots,
    ...(context.getSessionForFilePath
      ? { getSessionForFilePath: context.getSessionForFilePath }
      : {})
  };
  const resolverContext = {
    ast: context.session.ast,
    options: resolverOptions,
    analysis: context.session.analysis,
    cache: resolverCache
  };

  const interfaceResolution = await resolveInterfaceStatementAcrossFiles(
    context.session.ast,
    baseName,
    resolverOptions,
    resolverCache
  );
  if (interfaceResolution) {
    if (interfaceResolution.filePath.includes("/node_modules/")) {
      const nodeModuleDefinition = await resolveImportedNodeModuleObjectLiteralPropertyDefinition(
        context,
        baseName,
        propertyName
      );
      if (nodeModuleDefinition) {
        return nodeModuleDefinition;
      }
    }

    const memberDeclaration = await resolveInterfaceMemberDeclaration(
      interfaceResolution,
      propertyName,
      trimmed,
      resolverContext
    );
    if (memberDeclaration) {
      const range = classMemberDeclarationRangeByName(memberDeclaration.declaration, propertyName)
        ?? await fallbackInterfaceMemberRangeInFile(
          context,
          memberDeclaration.filePath,
          memberDeclaration.declaration.name.name,
          propertyName
        );
      if (range) {
        return {
          uri: pathToUri(memberDeclaration.filePath),
          range
        };
      }
    }
  }

  const classResolution = await resolveClassStatementAcrossFiles(
    context.session.ast,
    baseName,
    resolverOptions,
    resolverCache
  );
  if (classResolution) {
    if (classResolution.filePath.includes("/node_modules/")) {
      const nodeModuleDefinition = await resolveImportedNodeModuleObjectLiteralPropertyDefinition(
        context,
        baseName,
        propertyName
      );
      if (nodeModuleDefinition) {
        return nodeModuleDefinition;
      }
    }

    const memberDeclaration = await resolveClassMemberDeclaration(
      classResolution,
      propertyName,
      trimmed,
      resolverContext
    );
    if (memberDeclaration) {
      const range = classMemberDeclarationRangeByName(memberDeclaration.declaration, propertyName)
        ?? (memberDeclaration.declaration instanceof InterfaceStatement
          ? await fallbackInterfaceMemberRangeInFile(
            context,
            memberDeclaration.filePath,
            memberDeclaration.declaration.name.name,
            propertyName
          )
          : null);
      if (range) {
        return {
          uri: pathToUri(memberDeclaration.filePath),
          range
        };
      }
    }
  }

  const typeAliasResolution = await resolveTypeAliasDefinitionAcrossFiles(context, baseName);
  if (typeAliasResolution) {
    const range = await fallbackTypeAliasMemberRangeInFile(
      context,
      typeAliasResolution.filePath,
      typeAliasResolution.declaration.name.name,
      propertyName
    );
    if (range) {
      return {
        uri: pathToUri(typeAliasResolution.filePath),
        range
      };
    }
  }

  for (const typeArgument of parsedType.typeArguments) {
    const resolved = await resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(context, typeArgument, propertyName);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

export async function resolveContextualObjectLiteralPropertyDefinition(
  context: ResolveContext
): Promise<Location | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }

  const propertyContext = contextualObjectProperty(
    context.session.ast,
    context.session.analysis,
    context.line,
    context.character
  );
  if (!propertyContext) {
    return null;
  }

  const expectedType = propertyContext.completionContext.expectedType;
  if (expectedType) {
    const directDefinition = await resolveDeclaredMemberDefinitionAcrossFiles(
      context,
      expectedType,
      propertyContext.propertyName
    );
    if (directDefinition) {
      return directDefinition;
    }
    const ownerTypeName = context.session.analysis.getContextualObjectLiteralPropertyOwnerTypeName(
      propertyContext.completionContext.objectLiteral,
      propertyContext.propertyName
    );
    if (ownerTypeName) {
      const ownerDefinition = await resolveDeclaredMemberDefinitionAcrossFiles(
        context,
        namedType(ownerTypeName),
        propertyContext.propertyName
      );
      if (ownerDefinition) {
        return ownerDefinition;
      }
    }
    const structuralShape = parseObjectTypeMembers(typeToString(expectedType));
    if (structuralShape?.members.some((member) => member.name === propertyContext.propertyName)) {
      const structuralDefinition = await resolveImportedNodeModuleStructuralObjectLiteralPropertyDefinition(
        context,
        propertyContext.propertyName
      );
      if (structuralDefinition) {
        return structuralDefinition;
      }
    }
  }

  const expectedTypeName = await resolveExpectedArgumentTypeName(
    context.session.ast,
    context.session.analysis,
    propertyContext.completionContext,
    {
      uri: context.uri,
      sourceRoots: context.sourceRoots,
      ...(context.getSessionForFilePath
        ? { getSessionForFilePath: context.getSessionForFilePath }
        : {})
    },
    false
  );
  if (expectedTypeName) {
    const declaredDefinition = await resolveDeclaredObjectLiteralPropertyDefinitionFromTypeName(
      context,
      expectedTypeName,
      propertyContext.propertyName
    );
    if (declaredDefinition) {
      return declaredDefinition;
    }
  }

  return null;
}

export async function resolveContextualObjectLiteralPropertyHover(
  context: ResolveContext
): Promise<Hover | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }

  const propertyContext = contextualObjectProperty(
    context.session.ast,
    context.session.analysis,
    context.line,
    context.character
  );
  if (!propertyContext) {
    return null;
  }

  const propertyInfo = await resolveObjectLiteralPropertyTypeName(
    context.session.ast,
    context.session.analysis,
    propertyContext.completionContext,
    propertyContext.propertyName,
    {
      uri: context.uri,
      sourceRoots: context.sourceRoots,
      ...(context.getSessionForFilePath
        ? { getSessionForFilePath: context.getSessionForFilePath }
        : {})
    }
  );
  if (!propertyInfo) {
    return null;
  }

  const keyRange = nodeRange(propertyContext.property.key);
  return {
    contents: createTypedHoverContents(propertyContext.propertyName, propertyInfo.typeName),
    ...(keyRange ? { range: keyRange } : {})
  };
}

export async function buildContextualObjectLiteralCompletionItems(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: CompletionRequestOptions
): Promise<CompletionItem[] | null> {
  const context = findObjectLiteralCompletionContext(ast, analysis, line, character);
  if (!context) {
    return null;
  }

  let shape = context.properties ? shapeFromContextualProperties(context.properties) : null;
  if (!shape) {
    const expectedTypeName = await resolveExpectedArgumentTypeName(ast, analysis, context, options);
    shape = expectedTypeName
      ? await resolveObjectLiteralShape(expectedTypeName, ast, analysis, options)
      : null;
  }
  if (!shape || shape.members.length === 0) {
    return [];
  }

  const availableMembers = shape.members
    .filter((member) => !context.usedPropertyNames.has(member.name));

  const memberSuggestions = availableMembers.map((member, index) => {
    return {
      label: member.name,
      kind: CompletionItemKind.Field,
      detail: `Object property: ${member.typeName}`,
      insertText: `${member.name}: `,
      sortText: `0-${String(index).padStart(4, "0")}-${member.name}`,
      command: {
        title: "Trigger suggest",
        command: CompletionCommand.TriggerSuggest
      }
    };
  });

  return memberSuggestions;
}

export async function buildContextualObjectLiteralValueCompletionItems(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: CompletionRequestOptions
): Promise<CompletionItem[] | null> {
  let propertyContext = contextualObjectProperty(
    ast,
    analysis,
    line,
    character,
    "value",
    options.text
  );
  let resolvedAnalysis = analysis;
  if (!propertyContext && options.text && options.recoverAnalysisSession) {
    const offset = positionToOffset(options.text, line, character);
    const recoveredText = `${options.text.slice(0, offset)}null${options.text.slice(offset)}`;
    const recoveredSession = await options.recoverAnalysisSession(recoveredText);
    if (recoveredSession.ast && recoveredSession.analysis) {
      const recoveredContext = contextualObjectProperty(
        recoveredSession.ast,
        recoveredSession.analysis,
        line,
        character,
        "value",
        recoveredText
      );
      if (recoveredContext) {
        propertyContext = recoveredContext;
        resolvedAnalysis = recoveredSession.analysis;
      }
    }
  }
  if (!propertyContext) {
    return null;
  }

  const { property, propertyName, completionContext } = propertyContext;
  const choices = objectValueChoices(resolvedAnalysis, completionContext.objectLiteral, propertyName);
  const quote = literalQuoteAt(property.value, { line, character });
  const stringRange = quote ? nodeRange(property.value) : null;
  const items: CompletionItem[] = [];
  function add(label: string, insertText: string, detail: string, kind: CompletionItemKind): void {
    const item: CompletionItem = {
      label, kind, insertText, detail: detail + " for " + propertyName,
      sortText: "0-" + String(items.length).padStart(4, "0") + "-" + label
    };
    if (stringRange && quote) {
      item.textEdit = {
        range: {
          start: { ...stringRange.start, character: stringRange.start.character + 1 },
          end: { ...stringRange.end, character: stringRange.end.character - 1 }
        },
        newText: quotedLiteralContent(insertText, quote)
      };
    }
    items.push(item);
  }
  for (const choice of choices) {
    if (choice instanceof LiteralType) {
      if (quote && choice.base !== "string") continue;
      const detail = choice.base === "string" ? "String" : choice.base === "number" ? "Numeric" : "Boolean";
      add(String(choice.value), typeToString(choice), detail + " literal value", CompletionItemKind.Value);
    } else if (!quote) {
      for (const member of choice.declaration.members) {
        const insert = choice.name + "." + member.name.name;
        add(member.name.name, insert, "Enum value: " + insert, CompletionItemKind.EnumMember);
      }
    }
  }
  return items;
}
