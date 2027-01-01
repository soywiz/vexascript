import { FunctionType, ObjectType, UnionType, IntersectionType, isUnknownType } from "../analysis/types";
import { Identifier, MemberExpression } from "compiler/syntax/ast";
import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { type AnalysisType } from "compiler/analysis/types";
import type { Hover, Location } from "vscode-languageserver/node.js";
import { pathToUri, uriToFilePath } from "./importFixes";
import { nodeRange } from "./ranges";
import { resolveImportedOperatorDefinition } from "./operatorNavigation";
import { findImportBindingByLocalName, getSessionForFilePath, readTextDocument, resolveCanonicalSymbol, resolveReexportAt, type ResolveContext } from "./crossFileContext";
import { findMemberExpressionAtPosition, inlineFieldRange, receiverTypeNamesForMember, resolveCanonicalMemberSymbol, resolveEnumMemberSymbol } from "./crossFileTypeResolution";
import { resolveDeclaredMemberDefinitionAcrossFiles } from "./crossFileDeclaredMemberDefinition";
import {
  resolveNodeModulesModuleObjectMemberDefinition,
  resolveInScopeExtensionMemberDeclarationAcrossFiles,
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
import { resolveImportPathDefinition, resolveImportPathHover, resolveImportSpecifierDefinition } from "./importPathNavigation";
import { findAmbientNamespaceLocation } from "./crossFileContext";
import { candidateCharacters, createDefinitionLocation, createHover, createTypedHoverContents, createTypescriptHoverContents } from "./navigation";
import { extname } from "compiler/utils/path";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import { readDocumentationInfoFromNamedNode } from "./documentation";
import { resolveBaseConstructorCall, resolveConstructorCall, resolveNamedArgumentParameter } from "./callNavigation";
import {
  resolveBaseMethodOverrides,
  resolveMethodImplementations,
  resolveOverriddenMethodDefinition
} from "./memberHierarchyNavigation";
import { resolveJsxDefinition } from "./jsxNavigation";
import { resolveImportedBindingDefinitionFromSession, resolveTypeIdentifierDefinition, resolveTypeIdentifierHover } from "./typeNavigation";

export { resolveMemberHoverAcrossFiles } from "./crossFileMemberHover";

/**
 * Cross-file navigation operations: go-to-definition, hover, references, and
 * rename across local module imports. The shared plumbing lives in sibling
 * modules — resolve-context/session contracts and canonical symbol resolution
 * in crossFileContext.ts, member/type shape and declaration resolution in
 * crossFileTypeResolution.ts — so each operation here stays focused on
 * orchestrating those helpers into an LSP response.
 */

// Only probe adjacent columns when the cursor has no bound symbol. At the
// start of a call argument, the preceding column can still match the callee.
function navigationCharacters(context: ResolveContext): number[] {
  return context.session.analysis?.getSymbolAt(context.line, context.character)
    ? [context.character]
    : candidateCharacters(context.character);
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

// Use the checked callee before walking the hierarchy by name.
function selectedMethodDefinition(context: ResolveContext, member: MemberExpression): Location | null {
  const { analysis, ast, externalDeclarationLocations } = context.session;
  const method = analysis?.getSelectedCallResolution(member)?.overload.methodOrigin;
  if (!method) return null;
  const range = nodeRange(method.declaration.name);
  if (!range) return null;
  const external = externalDeclarationLocations?.get(method.owner);
  if (external) return { uri: pathToUri(external.filePath), range };
  if (ast?.body.some(statement => unwrapExportedDeclaration(statement) === method.owner)) {
    return { uri: context.uri, range };
  }
  return null;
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
  const extensionDeclaration = await resolveInScopeExtensionMemberDeclarationAcrossFiles(
    context, context.session.analysis.getImplicitReceiverExtensionIdentifiers().get(memberExpression.property), memberName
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

  const selected = selectedMethodDefinition(context, memberExpression);
  if (selected) return selected;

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

export async function resolveDefinitionAcrossFiles(context: ResolveContext): Promise<Location | null> {
  const forwarded = await resolveReexportAt(context);
  if (forwarded) return { uri: pathToUri(forwarded.target.filePath), range: forwarded.target.range };
  const operator = context.session.analysis?.getOperatorSymbolAt(context.line, context.character);
  const operatorDefinition = operator && resolveImportedOperatorDefinition(context, operator.symbol.node);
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

  // An unannotated operator's return type lives in the declaring session.
  const operator = context.session.analysis?.getOperatorSymbolAt(context.line, context.character);
  if (operator?.symbol.kind === "method" && operator.symbol.type instanceof FunctionType &&
      isUnknownType(operator.symbol.type.returnType)) {
    const name = operator.symbol.node;
    const imported = resolveImportedOperatorDefinition(context, name);
    const path = imported && uriToFilePath(imported.uri);
    const owner = path ? await getSessionForFilePath(path, context) : context.session;
    const start = nodeRange(name)?.start;
    if (start && owner?.analysis?.getSymbolAt(start.line, start.character)?.symbol.name === operator.symbol.name) {
      const hover = createHover(owner.analysis, start.line, start.character, owner.ast ?? undefined);
      if (hover) return { ...hover, range: operator.range };
    }
  }

  for (const character of characters) {
    const namedArgument = await resolveNamedArgumentParameter(
      context,
      character,
      resolveDefinitionWithLocalFallback
    );
    if (namedArgument) {
      const documentation = readDocumentationInfoFromNamedNode(namedArgument.declaration)?.text;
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
