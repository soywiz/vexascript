import { ObjectType, UnionType, IntersectionType } from "../analysis/types";
import { ClassMethodMember, ClassStatement, Identifier, MemberExpression, NodeKind } from "compiler/syntax/ast";
import type { Node, Statement, TypeAliasStatement } from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
export { resolveMemberHoverAcrossFiles } from "./crossFileMemberHover";

/**
 * Cross-file navigation operations: go-to-definition, hover, references, and
 * rename across local module imports. The shared plumbing lives in sibling
 * modules — resolve-context/session contracts and canonical symbol resolution
 * in crossFileContext.ts, member/type shape and declaration resolution in
 * crossFileTypeResolution.ts — so each operation here stays focused on
 * orchestrating those helpers into an LSP response.
 */

import { type AnalysisType, typeToString } from "compiler/analysis/types";
import type { Hover, Location } from "vscode-languageserver/node.js";
import { pathToUri, uriToFilePath } from "./importFixes";
import { nodeRange } from "./ranges";
import {
  declarationDeclaresNode,
  declarationRangeForName,
  findModuleReceiverImport,
  findImportForSymbolNode,
  findImportBindingByLocalName,
  readTextDocument,
  resolveCanonicalSymbol,
  type ResolveContext
} from "./crossFileContext";
import {
  findMemberExpressionAtPosition,
  findTypeIdentifierAtPosition,
  inlineFieldRange,
  receiverTypeNamesForMember,
  resolveCanonicalMemberSymbol,
  resolveEnumMemberSymbol,
  resolveTypeDefinitionAcrossFiles
} from "./crossFileTypeResolution";
import { resolveDeclaredMemberDefinitionAcrossFiles } from "./crossFileDeclaredMemberDefinition";
import {
  resolveNodeModulesModuleObjectMemberDefinition,
  resolveInScopeExtensionMemberDeclarationAcrossFiles,
  resolveImportedExtensionMemberDeclarationAcrossFiles,
  resolveNodeModulesMemberDefinition,
  resolveNodeModulesStructuralMemberDefinition
} from "./crossFileMemberDefinitionSources";
import {
  resolveImplicitReceiverMemberDefinition
} from "./crossFileImplicitReceiver";
import { localFieldAt, literalFieldAt, resolveReferencesAcrossFiles as resolveReferencesAcrossFilesImpl } from "./crossFileReferences";
import {
  resolvePrepareRenameAcrossFiles as resolvePrepareRenameAcrossFilesImpl,
  resolveRenameAcrossFiles as resolveRenameAcrossFilesImpl
} from "./crossFileRename";
import {
  resolveMemberHoverAcrossFiles
} from "./crossFileMemberHover";
import {
  resolveAmbientImportedSymbolDefinition,
  resolveAmbientModuleObjectMemberDefinition,
  resolveAmbientReceiverDeclarationFilePath
} from "./crossFileAmbientNavigation";
import { resolveContextualObjectLiteralPropertyDefinition } from "./objectLiteralCompletion";
import { resolveContextualObjectLiteralPropertyHover } from "./objectLiteralCompletion";
import {
  resolveImportPathDefinition,
  resolveImportPathHover,
  resolveImportBindingDefinition,
  resolveImportSpecifierDefinition,
  resolveExportedSymbolDefinition
} from "./importPathNavigation";
import { findAmbientNamespaceLocation } from "./crossFileContext";
import {
  candidateCharacters,
  createDefinitionLocation,
  createHover,
  createTypedHoverContents,
  createTypescriptHoverContents,
  createTypeAliasHoverContents,
  createTypeAliasHoverContentsFromDeclaration
} from "./navigation";
import { findNodeModuleExportLocation, findNodeModuleMemberLocation, type NodeModuleMemberLocation } from "./nodeModulesTypings";
import { extname } from "compiler/utils/path";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import { readDocumentationInfoFromParameterLike } from "./documentation";
import { resolveBaseConstructorCall, resolveConstructorCall, resolveNamedArgumentParameter } from "./callNavigation";
import {
  resolveBaseMethodOverrides,
  resolveMethodImplementations,
  resolveOverriddenMethodDefinition
} from "./memberHierarchyNavigation";

async function resolveImportedSymbolDefinitionLocation(
  context: ResolveContext,
  localName: string
): Promise<Location | null> {
  const origin = context.session.importedSymbols?.get(localName)?.declarationOrigin;
  if (!origin) {
    return null;
  }

  const canonicalDefinition = await resolveExportedSymbolDefinition(
    context,
    origin.filePath,
    origin.exportedName
  );
  if (canonicalDefinition) {
    return canonicalDefinition;
  }

  const range = declarationRangeForName(origin.statement, origin.exportedName) ?? nodeRange(origin.statement);
  if (!range) {
    return null;
  }

  return {
    uri: pathToUri(origin.filePath),
    range
  };
}

// Only probe adjacent columns when the cursor has no bound symbol. At the
// start of a call argument, the preceding column can still match the callee.
function navigationCharacters(context: ResolveContext): number[] {
  return context.session.analysis?.getSymbolAt(context.line, context.character)
    ? [context.character]
    : candidateCharacters(context.character);
}

async function resolveJsxDefinition(context: ResolveContext, characters: number[]): Promise<Location | null> {
  const analysis = context.session.analysis;
  if (!analysis) {
    return null;
  }
  for (const character of characters) {
    const element = analysis.getJsxElementResolutionAt(context.line, character);
    if (element) {
      const definition = await resolveTypeDefinitionAcrossFiles(context, element.resolution.symbol.name);
      const range = definition ? nodeRange(definition.declaration.name) : null;
      if (definition && range) {
        return { uri: pathToUri(definition.filePath), range };
      }
    }

    const attribute = analysis.getJsxAttributeResolutionAt(context.line, character);
    const ownerTypeName = attribute?.resolution.ownerTypeName;
    if (attribute && ownerTypeName) {
      const definition = await resolveNodeModulesMemberDefinition(
        context,
        ownerTypeName,
        attribute.resolution.attribute.name
      );
      if (definition) {
        return definition;
      }
    }
  }
  return null;
}

function containsStructuralObjectType(type: AnalysisType): boolean {
  if (type instanceof ObjectType) {
    return true;
  }
  if (type instanceof IntersectionType || type instanceof UnionType) {
    return type.types.some((member) => containsStructuralObjectType(member));
  }
  return false;
}

async function resolveImportedBindingDefinitionFromSession(
  context: ResolveContext,
  character: number
): Promise<Location | null> {
  if (!context.session.analysis || !context.session.ast) {
    return null;
  }

  const symbolAt =
    context.session.analysis.getSymbolAt(context.line, character) ??
    context.session.analysis.getOperatorSymbolAt(context.line, character);
  if (!symbolAt) {
    return null;
  }

  const importBinding = findImportForSymbolNode(context.session.ast, symbolAt.symbol.node);
  if (!importBinding) {
    return null;
  }

  const currentFilePath = uriToFilePath(context.uri);
  const binding = findImportBindingByLocalName(context.session.ast.body, importBinding.localName);
  if (currentFilePath && binding) {
    const canonicalDefinition = await resolveImportBindingDefinition(context, currentFilePath, binding);
    if (canonicalDefinition) {
      return canonicalDefinition;
    }
  }
  return resolveImportedSymbolDefinitionLocation(context, importBinding.localName);
}

function splitImportTypeMemberName(typeName: string): { packageName: string; memberPath: string[] } | null {
  const match = /^import\("([^"]+)"\)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/.exec(typeName);
  const packageName = match?.[1];
  const memberPath = match?.[2]?.split(".").filter(Boolean) ?? [];
  if (!packageName || memberPath.length === 0 || packageName.startsWith(".") || packageName.startsWith("/")) {
    return null;
  }
  return { packageName, memberPath };
}

function visibleSymbolForTypeIdentifier(context: ResolveContext, identifier: Identifier) {
  if (!context.session.analysis || identifier.name.includes(".")) {
    return null;
  }
  const range = nodeRange(identifier);
  if (!range) {
    return null;
  }
  return context.session.analysis
    .getVisibleSymbolsAt(range.start.line, range.start.character)
    .find((candidate) => candidate.name === identifier.name) ?? null;
}

async function resolveLocalTypeIdentifierDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  const symbol = visibleSymbolForTypeIdentifier(context, identifier);
  if (symbol && context.session.ast) {
    const importBinding = findImportForSymbolNode(context.session.ast, symbol.node);
    const binding = importBinding
      ? findImportBindingByLocalName(context.session.ast.body, importBinding.localName)
      : null;
    const currentFilePath = uriToFilePath(context.uri);
    const importedDefinition = currentFilePath && binding
      ? await resolveImportBindingDefinition(context, currentFilePath, binding)
      : importBinding
        ? await resolveImportedSymbolDefinitionLocation(context, importBinding.localName)
        : null;
    if (importedDefinition) {
      return importedDefinition;
    }
  }
  const symbolRange = symbol ? nodeRange(symbol.node) : null;
  if (!symbolRange) {
    return null;
  }
  return {
    uri: context.uri,
    range: symbolRange
  };
}

function resolveLocalTypeIdentifierHover(context: ResolveContext, identifier: Identifier): Hover | null {
  const range = nodeRange(identifier);
  if (!range) {
    return null;
  }
  const symbol = visibleSymbolForTypeIdentifier(context, identifier);
  if (!symbol) {
    return null;
  }
  const typeLabel = symbol.valueType ?? (symbol.type ? typeToString(symbol.type) : "unknown");
  const typeAliasContents = createTypeAliasHoverContents(context.session.ast ?? undefined, identifier.name, typeLabel);
  if (typeAliasContents) {
    return {
      contents: typeAliasContents,
      range
    };
  }
  const importBinding = context.session.ast
    ? findImportForSymbolNode(context.session.ast, symbol.node)
    : null;
  const importedDeclaration = importBinding
    ? context.session.importedSymbols?.get(importBinding.localName)?.declarationOrigin?.statement
    : undefined;
  if (importedDeclaration?.kind === NodeKind.TypeAliasStatement) {
    return {
      contents: createTypeAliasHoverContentsFromDeclaration(
        importedDeclaration as TypeAliasStatement,
        identifier.name,
        typeLabel
      ),
      range
    };
  }
  return {
    contents: createTypedHoverContents(`${symbol.kind} ${symbol.name}`, typeLabel),
    range
  };
}

async function resolveNodeModuleLocation(
  context: ResolveContext,
  lookup: (currentFilePath: string) => Promise<NodeModuleMemberLocation | null>
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath) {
    return null;
  }
  const location = await lookup(currentFilePath);
  if (!location) {
    return null;
  }
  return {
    uri: pathToUri(location.typingsPath),
    range: location.range
  };
}

async function resolveNodeModuleExportDefinition(
  context: ResolveContext,
  packageName: string,
  exportName: string
): Promise<Location | null> {
  return resolveNodeModuleLocation(context, (currentFilePath) =>
    findNodeModuleExportLocation(currentFilePath, packageName, exportName, { vfs: context.vfs })
  );
}

async function resolveNodeModuleMemberDefinition(
  context: ResolveContext,
  packageName: string,
  typeName: string,
  memberName: string
): Promise<Location | null> {
  return resolveNodeModuleLocation(context, (currentFilePath) =>
    findNodeModuleMemberLocation(currentFilePath, packageName, typeName, memberName, { vfs: context.vfs })
  );
}

async function resolveImportTypeMemberDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  const importType = splitImportTypeMemberName(identifier.name);
  if (!importType) {
    return null;
  }
  return resolveNodeModuleTypePath(context, importType.packageName, importType.memberPath);
}

async function resolveNodeModuleTypePath(
  context: ResolveContext,
  packageName: string,
  memberPath: readonly string[]
): Promise<Location | null> {
  const memberName = memberPath.at(-1);
  if (!memberName) {
    return null;
  }
  if (memberPath.length === 1) {
    return resolveNodeModuleExportDefinition(context, packageName, memberName);
  }
  return resolveNodeModuleMemberDefinition(
    context,
    packageName,
    memberPath.slice(0, -1).join("."),
    memberName
  );
}

async function resolveQualifiedTypeMemberDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  if (!context.session.ast) {
    return null;
  }
  const memberPath = identifier.name.split(".").filter(Boolean);
  const receiverName = memberPath.shift();
  if (!receiverName || memberPath.length === 0) {
    return null;
  }
  const receiverImport = findModuleReceiverImport(context.session.ast, receiverName);
  if (!receiverImport || receiverImport.from.startsWith(".") || receiverImport.from.startsWith("/")) {
    return null;
  }
  return resolveNodeModuleTypePath(context, receiverImport.from, memberPath);
}

async function resolveTypeIdentifierDefinition(context: ResolveContext, characters: number[]): Promise<Location | null> {
  if (!context.session.ast) {
    return null;
  }
  for (const character of characters) {
    const typeIdentifier = findTypeIdentifierAtPosition(context.session.ast, context.line, character);
    if (!typeIdentifier) {
      continue;
    }
    const importTypeDefinition = await resolveImportTypeMemberDefinition(context, typeIdentifier);
    if (importTypeDefinition) {
      return importTypeDefinition;
    }
    const qualifiedDefinition = await resolveQualifiedTypeMemberDefinition(context, typeIdentifier);
    if (qualifiedDefinition) {
      return qualifiedDefinition;
    }
    const typeDefinition = await resolveTypeDefinitionAcrossFiles(context, typeIdentifier.name);
    if (typeDefinition) {
      return {
        uri: pathToUri(typeDefinition.filePath),
        range: nodeRange(typeDefinition.declaration.name) ?? nodeRange(typeIdentifier)!
      };
    }
    const localDefinition = await resolveLocalTypeIdentifierDefinition(context, typeIdentifier);
    if (localDefinition) {
      return localDefinition;
    }
  }
  return null;
}

async function resolveTypeIdentifierHover(context: ResolveContext, characters: number[]): Promise<Hover | null> {
  if (!context.session.ast) {
    return null;
  }
  for (const character of characters) {
    const typeIdentifier = findTypeIdentifierAtPosition(context.session.ast, context.line, character);
    if (!typeIdentifier) {
      continue;
    }
    const localHover = resolveLocalTypeIdentifierHover(context, typeIdentifier);
    if (localHover) {
      return localHover;
    }
    const range = nodeRange(typeIdentifier);
    if (!range) {
      continue;
    }
    const importTypeDefinition = await resolveImportTypeMemberDefinition(context, typeIdentifier);
    if (importTypeDefinition) {
      return {
        contents: createTypescriptHoverContents(`type ${typeIdentifier.name}`),
        range
      };
    }
    const qualifiedDefinition = await resolveQualifiedTypeMemberDefinition(context, typeIdentifier);
    if (qualifiedDefinition) {
      return {
        contents: createTypescriptHoverContents(`type ${typeIdentifier.name}`),
        range
      };
    }
    const typeDefinition = await resolveTypeDefinitionAcrossFiles(context, typeIdentifier.name);
    if (typeDefinition) {
      return {
        contents: createTypescriptHoverContents(
          `${typeDefinition.declaration instanceof ClassStatement ? "class" : "interface"} ${typeIdentifier.name}`
        ),
        range
      };
    }
  }
  return null;
}

interface JsonMemberAccess {
  receiverName: string;
  propertyPath: string[];
}

function jsonMemberAccess(memberExpression: MemberExpression): JsonMemberAccess | null {
  const propertyPath: string[] = [];
  let current: unknown = memberExpression;
  while (current instanceof MemberExpression) {
    if (current.computed || !(current.property instanceof Identifier)) {
      return null;
    }
    propertyPath.unshift(current.property.name);
    current = current.object;
  }
  return current instanceof Identifier && propertyPath.length > 0
    ? { receiverName: current.name, propertyPath }
    : null;
}

function jsonWhitespace(source: string, offset: number): number {
  while (/\s/.test(source[offset] ?? "")) {
    offset += 1;
  }
  return offset;
}

function jsonStringEnd(source: string, offset: number): number {
  let escaped = false;
  for (let index = offset + 1; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) {
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "\"") {
      return index + 1;
    }
  }
  return source.length;
}

function jsonPosition(source: string, offset: number): { line: number; character: number } {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return {
    line: source.slice(0, offset).split("\n").length - 1,
    character: offset - lineStart
  };
}

function findJsonPropertyRange(source: string, targetPath: readonly string[]): Location["range"] | null {
  try {
    JSON.parse(source);
  } catch {
    return null;
  }

  let found: Location["range"] | null = null;
  const scanValue = (initialOffset: number, path: readonly string[]): number => {
    const offset = jsonWhitespace(source, initialOffset);
    const character = source[offset];
    if (character === "\"") {
      return jsonStringEnd(source, offset);
    }
    if (character === "{") {
      let next = jsonWhitespace(source, offset + 1);
      while (source[next] !== "}" && next < source.length) {
        next = jsonWhitespace(source, next);
        const keyStart = next;
        const keyEnd = jsonStringEnd(source, keyStart);
        let key: string;
        try {
          key = JSON.parse(source.slice(keyStart, keyEnd)) as string;
        } catch {
          return source.length;
        }
        next = jsonWhitespace(source, keyEnd);
        if (source[next] !== ":") {
          return source.length;
        }
        next = jsonWhitespace(source, next + 1);
        const memberPath = [...path, key];
        if (!found && memberPath.length === targetPath.length && memberPath.every((part, index) => part === targetPath[index])) {
          found = {
            start: jsonPosition(source, keyStart + 1),
            end: jsonPosition(source, keyEnd - 1)
          };
        }
        next = scanValue(next, memberPath);
        next = jsonWhitespace(source, next);
        if (source[next] === ",") {
          next += 1;
        }
      }
      return next + 1;
    }
    if (character === "[") {
      let next = jsonWhitespace(source, offset + 1);
      while (source[next] !== "]" && next < source.length) {
        next = scanValue(next, path);
        next = jsonWhitespace(source, next);
        if (source[next] === ",") {
          next += 1;
        }
      }
      return next + 1;
    }
    let next = offset;
    while (next < source.length && !",]}".includes(source[next] ?? "")) {
      next += 1;
    }
    return next;
  };

  scanValue(0, []);
  return found;
}

async function resolveJsonMemberDefinition(
  context: ResolveContext,
  memberExpression: MemberExpression
): Promise<Location | null> {
  if (!context.session.ast) {
    return null;
  }
  const access = jsonMemberAccess(memberExpression);
  const currentFilePath = uriToFilePath(context.uri);
  if (!access || !currentFilePath) {
    return null;
  }
  const importBinding = findImportBindingByLocalName(context.session.ast.body, access.receiverName);
  if (!importBinding || (importBinding.kind !== "default" && importBinding.kind !== "namespace")) {
    return null;
  }
  const targetFilePath = await resolveImportTargetFilePath(currentFilePath, importBinding.from, context);
  if (!targetFilePath || extname(targetFilePath).toLowerCase() !== ".json") {
    return null;
  }
  const source = await readTextDocument(context, targetFilePath);
  const range = source ? findJsonPropertyRange(source, access.propertyPath) : null;
  return range
    ? { uri: pathToUri(targetFilePath), range }
    : null;
}

async function resolveMemberDefinitionAcrossFiles(context: ResolveContext): Promise<Location | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }
  const memberExpression = findMemberExpressionAtPosition(
    context.session.ast,
    context.line,
    context.character
  );
  if (memberExpression?.computed) {
    const owner = await resolveCanonicalMemberSymbol(context, memberExpression);
    return owner ? { uri: pathToUri(owner.filePath), range: owner.range } : null;
  }
  if (!memberExpression || !(memberExpression.property instanceof Identifier)) {
    return null;
  }

  const jsonDefinition = await resolveJsonMemberDefinition(context, memberExpression);
  if (jsonDefinition) {
    return jsonDefinition;
  }

  const objectType = context.session.analysis.getExpressionType(memberExpression.object);
  if (!objectType) {
    return null;
  }

  const memberName = (memberExpression.property as Identifier).name;
  const ambientModuleObjectDefinition = await resolveAmbientModuleObjectMemberDefinition(
    context,
    memberExpression,
    memberName
  );
  if (ambientModuleObjectDefinition) {
    return ambientModuleObjectDefinition;
  }
  const nodeModulesModuleObjectDefinition =
    memberExpression.object instanceof Identifier
      ? await resolveNodeModulesModuleObjectMemberDefinition(
        context,
        (memberExpression.object as Identifier).name,
        memberName
      )
      : null;
  if (nodeModulesModuleObjectDefinition) {
    return nodeModulesModuleObjectDefinition;
  }
  const receiverSymbol =
    memberExpression.object instanceof Identifier
      ? context.session.analysis.getSymbolAt(
        memberExpression.object.firstToken?.range.start.line ?? context.line,
        memberExpression.object.firstToken?.range.start.column ?? context.character
      )
      : null;
  const enumMember = resolveEnumMemberSymbol(context, memberExpression);
  if (enumMember) return { uri: pathToUri(enumMember.filePath), range: enumMember.range };
  const preferredAmbientReceiverFilePath = receiverSymbol
    ? resolveAmbientReceiverDeclarationFilePath(context, receiverSymbol.symbol.node, receiverSymbol.symbol.name)
    : null;
  // An in-scope extension property/method (e.g. `val number.seconds`,
  // `fun Point.foo()`, or `var Container.position` imported from another file)
  // takes precedence over the receiver's own class member, matching the type
  // checker (`resolveKnownMemberType` checks extensions before class members).
  // Resolving it first keeps definition/hover on the same member the diagnostics
  // use. It is gated on the extension being in scope (see
  // `resolveInScopeExtensionMemberDeclarationAcrossFiles`) so a not-imported
  // cross-file extension does not shadow the class member the type checker uses.
  const extensionDeclaration = await resolveInScopeExtensionMemberDeclarationAcrossFiles(
    context,
    objectType,
    memberName
  );
  if (extensionDeclaration) {
    const range = nodeRange(extensionDeclaration.declaration.name);
    if (range) {
      return {
        uri: pathToUri(extensionDeclaration.filePath),
        range
      };
    }
  }

  if (containsStructuralObjectType(objectType)) {
    const range = inlineFieldRange(context, memberExpression);
    if (range) return { uri: context.uri, range };
  }

  const declaredMemberDefinition = await resolveDeclaredMemberDefinitionAcrossFiles(
    context,
    objectType,
    memberName,
    preferredAmbientReceiverFilePath
  );
  if (declaredMemberDefinition) {
    return declaredMemberDefinition;
  }

  if (containsStructuralObjectType(objectType)) {
    const structuralDefinition = await resolveNodeModulesStructuralMemberDefinition(context, memberName);
    if (structuralDefinition) {
      return structuralDefinition;
    }
  }

  const importedExtensionDeclaration = await resolveImportedExtensionMemberDeclarationAcrossFiles(
    context,
    memberName
  );
  if (importedExtensionDeclaration) {
    const range = nodeRange(importedExtensionDeclaration.declaration.name);
    if (range) {
      return {
        uri: pathToUri(importedExtensionDeclaration.filePath),
        range
      };
    }
  }

  // Fallback: look for the member in node_modules .d.ts declarations. This
  // handles types whose namespace/interface is declared in a package's type
  // definitions rather than a local .vx file.
  for (const receiverTypeName of receiverTypeNamesForMember(objectType, memberName)) {
    const nodeModulesDefinition = await resolveNodeModulesMemberDefinition(
      context,
      receiverTypeName,
      memberName
    );
    if (nodeModulesDefinition) {
      return nodeModulesDefinition;
    }
  }

  return null;
}

function operatorDeclarationIncludes(statement: Statement, name: Node): boolean {
  return declarationDeclaresNode(statement, name) ||
    (statement instanceof ClassStatement && statement.members.some(
      (member) => member instanceof ClassMethodMember && member.name === name
    ));
}

function resolveImportedOperatorDefinition(context: ResolveContext): Location | null {
  const match = context.session.analysis?.getOperatorSymbolAt(context.line, context.character);
  if (!match) return null;
  const name = match.symbol.node;
  const range = nodeRange(name);
  if (!range) return null;
  const externalLocations = context.session.externalDeclarationLocations;
  if (externalLocations) {
    for (const [statement, origin] of externalLocations) {
      if (operatorDeclarationIncludes(statement, name)) {
        return { uri: pathToUri(origin.filePath), range };
      }
    }
  }
  const importedSymbols = context.session.importedSymbols;
  if (importedSymbols) {
    for (const imported of importedSymbols.values()) {
      const origin = imported.declarationOrigin;
      if (origin && operatorDeclarationIncludes(origin.statement, name)) {
        return { uri: pathToUri(origin.filePath), range };
      }
    }
  }
  return null;
}

export async function resolveDefinitionAcrossFiles(context: ResolveContext): Promise<Location | null> {
  const operatorDefinition = resolveImportedOperatorDefinition(context);
  if (operatorDefinition) return operatorDefinition;

  const importPathDefinition = await resolveImportPathDefinition(context);
  if (importPathDefinition) {
    return importPathDefinition;
  }

  const importSpecifierDefinition = await resolveImportSpecifierDefinition(context);
  if (importSpecifierDefinition) {
    return importSpecifierDefinition;
  }

  const characters = navigationCharacters(context);
  const jsxDefinition = await resolveJsxDefinition(context, characters);
  if (jsxDefinition) {
    return jsxDefinition;
  }

  for (const character of characters) {
    const namedArgument = await resolveNamedArgumentParameter(
      context,
      character,
      resolveDefinitionWithLocalFallback
    );
    if (namedArgument) {
      return namedArgument.location;
    }
  }

  for (const character of characters) {
    const baseConstructorCall = await resolveBaseConstructorCall(context, character);
    if (baseConstructorCall) {
      return baseConstructorCall.location;
    }
    const constructorCall = await resolveConstructorCall(context, character);
    if (constructorCall) {
      return constructorCall.location;
    }
  }

  for (const character of characters) {
    const objectLiteralPropertyDefinition = await resolveContextualObjectLiteralPropertyDefinition({ ...context, character });
    if (objectLiteralPropertyDefinition) {
      return objectLiteralPropertyDefinition;
    }
  }

  for (const character of characters) {
    const memberDefinition = await resolveMemberDefinitionAcrossFiles({ ...context, character });
    if (memberDefinition) {
      return memberDefinition;
    }
  }

  const property = localFieldAt(context);
  if (property && property.range !== property.field.declaration) {
    return { uri: context.uri, range: property.field.declaration };
  }
  const literal = await literalFieldAt(context);
  if (literal) return { uri: pathToUri(literal.symbol.filePath), range: literal.symbol.range };

  const implicitReceiverDefinition = await resolveImplicitReceiverMemberDefinition(context);
  if (implicitReceiverDefinition) {
    return implicitReceiverDefinition;
  }

  const typeIdentifierDefinition = await resolveTypeIdentifierDefinition(context, characters);
  if (typeIdentifierDefinition) {
    return typeIdentifierDefinition;
  }

  for (const character of characters) {
    const ambientImportedSymbolDefinition = await resolveAmbientImportedSymbolDefinition({ ...context, character });
    if (ambientImportedSymbolDefinition) {
      return ambientImportedSymbolDefinition;
    }
  }

  for (const character of characters) {
    const importedBindingDefinition = await resolveImportedBindingDefinitionFromSession(context, character);
    if (importedBindingDefinition) {
      return importedBindingDefinition;
    }
  }

  for (const character of characters) {
    const symbol = await resolveCanonicalSymbol({ ...context, character });
    if (symbol) {
      return {
        uri: pathToUri(symbol.filePath),
        range: symbol.range
      };
    }
  }

  if (context.session.analysis) {
    for (const character of characters) {
      const symbolAt =
        context.session.analysis.getSymbolAt(context.line, character) ??
        context.session.analysis.getOperatorSymbolAt(context.line, character);
      const ambientNamespaceLocation = symbolAt
        ? findAmbientNamespaceLocation(context.session, symbolAt.symbol.name)
        : null;
      if (ambientNamespaceLocation) {
        return {
          uri: pathToUri(ambientNamespaceLocation.filePath),
          range: ambientNamespaceLocation.range
        };
      }
    }
  }
  return null;
}

/**
 * Resolves go-to-definition preferring cross-file navigation (imports, member
 * access across modules) and falling back to local navigation (doc comment
 * parameter refs, annotation refs, local symbol declarations).
 *
 * This is the canonical resolution order: cross-file first so that clicking an
 * imported name jumps to its declaration in the source file rather than to the
 * import specifier on the current file.
 */
export async function resolveDefinitionWithLocalFallback(
  context: ResolveContext
): Promise<Location | null> {
  const openingTagTarget = context.session.analysis?.getJsxOpeningTagTargetAt(
    context.line,
    context.character
  );
  if (openingTagTarget) {
    return resolveDefinitionWithLocalFallback({
      ...context,
      line: openingTagTarget.position.line,
      character: openingTagTarget.position.character
    });
  }

  const overriddenMethodDefinition = await resolveOverriddenMethodDefinition(context);
  if (overriddenMethodDefinition) {
    return overriddenMethodDefinition;
  }

  const crossFile = await resolveDefinitionAcrossFiles(context);
  if (crossFile) {
    return crossFile;
  }
  if (!context.session.analysis) {
    return null;
  }
  return createDefinitionLocation(
    context.session.analysis,
    context.uri,
    context.line,
    context.character,
    context.session.ast ?? undefined
  );
}

/**
 * Definition targets used by Cmd/Ctrl-click. A base method declaration opens
 * its overriding declarations, while every other symbol keeps ordinary
 * go-to-definition behavior.
 */
export async function resolveDefinitionTargetsWithLocalFallback(
  context: ResolveContext
): Promise<Location | Location[] | null> {
  const overrides = await resolveBaseMethodOverrides(context);
  return overrides ?? resolveDefinitionWithLocalFallback(context);
}

/** Resolves LSP implementations independently from ordinary definition lookup. */
export async function resolveImplementationsAcrossFiles(
  context: ResolveContext
): Promise<Location[]> {
  const definition = await resolveDefinitionWithLocalFallback(context);
  if (!definition) {
    return [];
  }
  return resolveMethodImplementations(context, definition);
}

export async function resolveReferencesAcrossFiles(
  context: ResolveContext,
  includeDeclaration: boolean
): Promise<Location[]> {
  return resolveReferencesAcrossFilesImpl(context, includeDeclaration);
}

/**
 * Unified hover entrypoint. Runs the full cascade:
 * 1. Import path hover (cursor on a string literal import path)
 * 2. Member hover (cursor on a member access expression), with candidate
 *    character probing
 * 3. Local hover fallback (doc-comment params, annotations, analysis hover)
 */
export async function resolveHoverWithLocalFallback(context: ResolveContext): Promise<Hover | null> {
  const openingTagTarget = context.session.analysis?.getJsxOpeningTagTargetAt(
    context.line,
    context.character
  );
  if (openingTagTarget) {
    const openingHover = await resolveHoverWithLocalFallback({
      ...context,
      line: openingTagTarget.position.line,
      character: openingTagTarget.position.character
    });
    return openingHover
      ? { ...openingHover, range: openingTagTarget.closingRange }
      : null;
  }

  const characters = navigationCharacters(context);
  const importHover = await resolveImportPathHover(context);
  if (importHover) {
    return importHover;
  }

  for (const character of characters) {
    const namedArgument = await resolveNamedArgumentParameter(
      context,
      character,
      resolveDefinitionWithLocalFallback
    );
    if (namedArgument) {
      const documentation = readDocumentationInfoFromParameterLike(namedArgument.declaration)?.text;
      return {
        contents: createTypedHoverContents(
          `parameter ${bindingNameText(namedArgument.declaration.name)}`,
          namedArgument.declaration.typeAnnotation?.name ?? "unknown",
          documentation
        ),
        range: namedArgument.argumentRange
      };
    }
  }

  for (const character of characters) {
    const baseConstructorCall = await resolveBaseConstructorCall(context, character);
    if (baseConstructorCall) {
      return {
        contents: createTypescriptHoverContents(baseConstructorCall.label, baseConstructorCall.documentation),
        range: baseConstructorCall.callRange
      };
    }
    const constructorCall = await resolveConstructorCall(context, character);
    if (constructorCall) {
      return {
        contents: createTypescriptHoverContents(constructorCall.label, constructorCall.documentation),
        range: constructorCall.callRange
      };
    }
  }

  for (const character of characters) {
    const objectLiteralPropertyHover = await resolveContextualObjectLiteralPropertyHover({ ...context, character });
    if (objectLiteralPropertyHover) {
      return objectLiteralPropertyHover;
    }
  }

  for (const character of characters) {
    const memberHover = await resolveMemberHoverAcrossFiles({ ...context, character });
    if (memberHover) {
      return memberHover;
    }
  }

  if (!context.session.analysis) {
    return null;
  }
  const typeIdentifierHover = await resolveTypeIdentifierHover(context, characters);
  if (typeIdentifierHover) {
    return typeIdentifierHover;
  }
  return createHover(context.session.analysis, context.line, context.character, context.session.ast ?? undefined, {
    ambientModuleDeclarations: context.session.ambientModuleDeclarations,
    importedSymbols: context.session.importedSymbols
  });
}

export async function resolvePrepareRenameAcrossFiles(
  context: ResolveContext
): Promise<import("vscode-languageserver/node.js").PrepareRenameResult | null> {
  return resolvePrepareRenameAcrossFilesImpl(context);
}

export async function resolveRenameAcrossFiles(
  context: ResolveContext,
  newName: string
): Promise<import("vscode-languageserver/node.js").WorkspaceEdit | null> {
  return resolveRenameAcrossFilesImpl(context, newName);
}
