import { removeNullishFromType } from "../analysis/typeOperations";
import type { Analysis, AnalysisSymbolMatch } from "../analysis/Analysis";
import {
  ArrayType,
  BuiltinType,
  IntersectionType,
  NamedType,
  ObjectType,
  UnionType,
  type AnalysisType
} from "../analysis/types";
import { ClassFieldMember, ClassStatement, EnumStatement, FunctionParameter, FunctionStatement, Identifier, ImportStatement, InterfacePropertyMember, InterfaceStatement, MemberExpression, memberExpressionFromPropertyReference, NodeKind, nodeStartOffset, PropertyReferenceExpression, StringLiteral, TypeAliasStatement, VarStatement } from "compiler/syntax/ast";
import { visitTypeAnnotations } from "./typeReferences";
import type { Program, Statement } from "compiler/syntax/ast";
import { SourcePosition, SourceRange, Token, TokenType, tokenize } from "compiler/lexer/tokenizer";
/**
 * Shared cross-file member/type resolution helpers: class/interface/type-alias
 * member shape extraction, cross-file type-declaration resolution, and
 * position lookups for type identifiers, member expressions, and member
 * declarations. Used by the definition/hover/references operations in
 * crossFileNavigation.ts.
 */
import {
  classPropertyParameters, createClassResolverCache, findMergedInterfaceStatementInProgram,
  resolveClassStatementAcrossFiles, resolveInterfaceStatementAcrossFiles
} from "./classResolver";
import {
  ambientDeclarationLocationForSymbol,
  effectiveSourceRoots,
  importBindings,
  preferVirtualRuntimeDeclarationFilePath,
  readTextDocument
} from "./crossFileContext";
import type { ResolveContext } from "./crossFileContext";
import { findTopLevelDeclarationInProgram } from "compiler/modulegraph/navigation";
import { resolveTopLevelDeclarationAcrossFiles } from "./declarationResolver";
import { resolveInScopeExtensionMemberDeclarationAcrossFiles } from "./crossFileMemberDefinitionSources";
import { uriToFilePath } from "./importFixes";
import { findBestMatchAtPosition } from "./nodeSearch";
import { findExternalDeclarationMemberLocation } from "./nodeModulesTypings";
import { getNodeModuleTypings } from "compiler/modulegraph/packageTypes";
import { comparePosition, containsPosition, nodeRange, type NodeRange } from "./ranges";
import { formatFunctionTypeLabel } from "./functionTypeDisplay";
import { findMatchingTypeDelimiter, findTopLevelTypeCharacter, splitOptionalTypeSuffix, splitTopLevelDelimitedTypeText, splitTopLevelTypeText, stripEnclosingTypeParens } from "compiler/analysis/typeNames";


import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { unwrapExportedDeclaration, walkAst } from "compiler/syntax/traversal";
import { getDomDeclarationFilePath } from "compiler/runtime/domDeclarations";
import { getEcmaScriptRuntimeDeclarationFilePath, getEcmaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";
import { dirname } from "compiler/utils/path";


export interface CanonicalMemberSymbol {
  extension?: "method" | "property";
  enumMember?: boolean;
  interfaceMember?: boolean;
  className: string;
  memberName: string;
  filePath: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface ClassMemberInfo {
  memberName: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  typeLabel: string;
  sourceKind: "primary-constructor" | "field" | "method";
}

/**
 * Returns the declaration type names that can own a member on a resolved
 * receiver. Structural mapped/utility types retain the exact owner per
 * property, which lets navigation follow the member back to its declaration
 * instead of guessing by member name across every loaded package.
 */
export function receiverTypeNamesForMember(
  objectType: AnalysisType,
  memberName: string
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const push = (name: string | undefined) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  const visit = (type: AnalysisType) => {
    if (type instanceof ArrayType) {
      push("Array");
      return;
    }
    if ((type instanceof NamedType || type instanceof BuiltinType) && type.name === "int") {
      push("int");
      push("number");
      return;
    }
    if (type instanceof NamedType || type instanceof BuiltinType) {
      push(type.name);
      return;
    }
    if (type instanceof ObjectType) {
      push(type.propertyOwnerTypeNames?.get(memberName));
      return;
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      for (const memberType of type.types) visit(memberType);
    }
  };
  visit(objectType);
  return names;
}

export type TypeLikeDeclaration = ClassStatement | InterfaceStatement;

export interface ObjectTypeMemberInfo {
  memberName: string;
  typeLabel: string;
  kind: "field" | "method";
}

export function classMemberDeclarationRangeByName(
  classStatement: TypeLikeDeclaration,
  memberName: string,
  overloadIndex = 0
): { start: { line: number; character: number }; end: { line: number; character: number } } | null {
  if (classStatement instanceof ClassStatement) {
    for (const parameter of classPropertyParameters(classStatement)) {
      if (bindingNameText(parameter.name) !== memberName) {
        continue;
      }
      const range = nodeRange(parameter.name);
      if (range) {
        return range;
      }
    }
  }

  let first: NodeRange | null = null;
  for (const member of classStatement.members) {
    if (member.name.name !== memberName) continue;
    const range = nodeRange(member.name);
    first ??= range;
    if (overloadIndex-- === 0 && range) return range;
  }
  return first;
}

export async function fallbackInterfaceMemberRangeInFile(
  context: ResolveContext,
  filePath: string,
  interfaceName: string,
  memberName: string
): Promise<{ start: { line: number; character: number }; end: { line: number; character: number } } | null> {
  const source = await readTextDocument(context, filePath);
  if (source === null) {
    return null;
  }
  const lines = source.split("\n");
  const interfacePattern = new RegExp(`\\binterface\\s+${interfaceName}\\b`);
  const memberPattern = new RegExp(`\\b${memberName}\\b`);

  let interfaceLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (interfacePattern.test(lines[i] ?? "")) {
      interfaceLine = i;
      break;
    }
  }
  if (interfaceLine < 0) {
    return null;
  }

  let braceDepth = 0;
  let enteredBody = false;
  for (let i = interfaceLine; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const char of lineText) {
      if (char === "{") {
        braceDepth += 1;
        enteredBody = true;
      } else if (char === "}") {
        braceDepth -= 1;
      }
    }
    if (enteredBody && braceDepth <= 0) {
      break;
    }
    const match = memberPattern.exec(lineText);
    if (!match) {
      continue;
    }
    return {
      start: { line: i, character: match.index },
      end: { line: i, character: match.index + memberName.length }
    };
  }

  return null;
}

export async function fallbackTypeAliasMemberRangeInFile(
  context: ResolveContext,
  filePath: string,
  typeAliasName: string,
  memberName: string
): Promise<{ start: { line: number; character: number }; end: { line: number; character: number } } | null> {
  const source = await readTextDocument(context, filePath);
  if (source === null) {
    return null;
  }
  const lines = source.split("\n");
  const typePattern = new RegExp(`\\btype\\s+${typeAliasName}\\b`);
  const memberPattern = new RegExp(`\\b${memberName}\\b`);

  let typeLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (typePattern.test(lines[i] ?? "")) {
      typeLine = i;
      break;
    }
  }
  if (typeLine < 0) {
    return null;
  }

  let braceDepth = 0;
  let enteredBody = false;
  for (let i = typeLine; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const char of lineText) {
      if (char === "{") {
        braceDepth += 1;
        enteredBody = true;
      } else if (char === "}") {
        braceDepth -= 1;
      }
    }
    if (enteredBody && braceDepth <= 0) {
      break;
    }
    const match = memberPattern.exec(lineText);
    if (!match) {
      continue;
    }
    return {
      start: { line: i, character: match.index },
      end: { line: i, character: match.index + memberName.length }
    };
  }

  return null;
}

export function functionTypeLabelFromParameters(
  parameters: FunctionParameter[],
  returnTypeName?: string
): string {
  const resolvedParameters = parameters.map((parameter) => ({
    name: bindingNameText(parameter.name),
    typeName: parameter.typeAnnotation?.name ?? "unknown",
    optional: parameter.optional === true,
    rest: parameter.rest === true
  }));
  return formatFunctionTypeLabel(resolvedParameters, returnTypeName ?? "void");
}

export function classMemberInfoByName(
  classStatement: TypeLikeDeclaration,
  memberName: string
): ClassMemberInfo | null {
  if (classStatement instanceof InterfaceStatement) {
    for (const member of classStatement.members) {
      if (member.name.name !== memberName) {
        continue;
      }
      const range = nodeRange(member.name);
      if (!range) {
        return null;
      }
      if (member instanceof InterfacePropertyMember) {
        return {
          memberName,
          range,
          typeLabel: member.typeAnnotation.name,
          sourceKind: "field"
        };
      }
      return {
        memberName,
        range,
        typeLabel: functionTypeLabelFromParameters(member.parameters, member.returnType?.name),
        sourceKind: "method"
      };
    }
    return null;
  }

  for (const parameter of classPropertyParameters(classStatement)) {
    if (bindingNameText(parameter.name) !== memberName) {
      continue;
    }
    const range = nodeRange(parameter.name);
    if (!range) {
      return null;
    }
    return {
      memberName,
      range,
      typeLabel: parameter.typeAnnotation?.name ?? "unknown",
      sourceKind: "primary-constructor"
    };
  }

  for (const member of classStatement.members) {
    if (member.name.name !== memberName) {
      continue;
    }
    const range = nodeRange(member.name);
    if (!range) {
      return null;
    }
    if (member instanceof ClassFieldMember) {
      return {
        memberName,
        range,
        typeLabel: member.typeAnnotation?.name ?? "unknown",
        sourceKind: "field"
      };
    }
    return {
      memberName,
      range,
      typeLabel: functionTypeLabelFromParameters(member.parameters, member.returnType?.name),
      sourceKind: "method"
    };
  }

  return null;
}

export function parseObjectTypeMemberInfo(
  objectTypeText: string,
  memberName: string
): ObjectTypeMemberInfo | null {
  const targetTypeText = objectTypeText.trim();
  const intersectionMembers = splitTopLevelTypeText(targetTypeText, "&");
  if (intersectionMembers.length > 1) {
    for (const intersectionMember of intersectionMembers) {
      const member = parseObjectTypeMemberInfo(intersectionMember, memberName);
      if (member) {
        return member;
      }
    }
    return null;
  }
  if (!targetTypeText.startsWith("{") || !targetTypeText.endsWith("}")) {
    return null;
  }

  const body = targetTypeText.slice(1, -1).trim();
  if (body.length === 0) {
    return null;
  }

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
      const candidateName = trimmedEntry.slice(0, methodOpenParen).trim().replace(/\?$/, "");
      if (candidateName !== memberName) {
        continue;
      }
      return {
        memberName,
        kind: "method",
        typeLabel: trimmedEntry.slice(methodOpenParen).trim()
      };
    }

    if (propertyColon < 0) {
      continue;
    }
    const candidateName = trimmedEntry
      .slice(0, propertyColon)
      .trim()
      .replace(/^readonly\s+/u, "")
      .replace(/\?$/, "");
    if (candidateName !== memberName) {
      continue;
    }
    return {
      memberName,
      kind: "field",
      typeLabel: trimmedEntry.slice(propertyColon + 1).trim()
    };
  }

  return null;
}

/** Hover and definition must resolve the same class and any merged interface
 * with the same declaration locations, including bases imported by an ancestor. */
export async function resolveMemberOwners(
  context: ResolveContext,
  typeName: string,
  primary: { declaration: TypeLikeDeclaration; filePath: string },
  cache = createClassResolverCache()
) {
  const { externalDeclarationLocations } = context.session;
  const options = {
    uri: context.uri,
    sourceRoots: context.sourceRoots,
    ...(externalDeclarationLocations ? { externalDeclarationLocations } : {}),
    ...(context.getSessionForFilePath ? { getSessionForFilePath: context.getSessionForFilePath } : {})
  };
  const ast = context.session.ast!;
  const resolverContext = { ast, options, analysis: context.session.analysis!, cache };
  let classOwner = primary.declaration instanceof ClassStatement
    ? { classStatement: primary.declaration, filePath: primary.filePath }
    : await resolveClassStatementAcrossFiles(ast, typeName, options, cache);
  if (!classOwner) {
    const ambient = await resolveAmbientTypeDefinitionOfKind(context, typeName, NodeKind.ClassStatement, primary.filePath);
    if (ambient?.declaration instanceof ClassStatement) {
      classOwner = { classStatement: ambient.declaration, filePath: ambient.filePath };
    }
  }
  let interfaceOwner = primary.declaration instanceof InterfaceStatement
    ? { interfaceStatement: primary.declaration, filePath: primary.filePath }
    : await resolveInterfaceStatementAcrossFiles(ast, typeName, options, cache);
  if (!interfaceOwner) {
    const ambient = await resolveAmbientTypeDefinitionOfKind(context, typeName, NodeKind.InterfaceStatement, primary.filePath);
    if (ambient?.declaration instanceof InterfaceStatement) {
      interfaceOwner = { interfaceStatement: ambient.declaration, filePath: ambient.filePath };
    }
  }
  return { resolverContext, classOwner, interfaceOwner };
}

export async function resolveTypeDefinitionAcrossFiles(
  context: ResolveContext,
  typeName: string,
  preferredAmbientFilePath?: string
): Promise<{ declaration: TypeLikeDeclaration; filePath: string } | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  const isTypeLikeDeclaration = (statement: Statement): statement is TypeLikeDeclaration =>
    statement instanceof ClassStatement || statement instanceof InterfaceStatement;
  const localDeclaration = findTopLevelDeclarationInProgram(
    context.session.ast,
    typeName,
    isTypeLikeDeclaration
  );
  if (localDeclaration) {
    return { declaration: localDeclaration, filePath: currentFilePath };
  }

  for (const statement of context.session.externalDeclarations ?? []) {
    const declaration = unwrapExportedDeclaration(statement) ?? statement;
    if (!isTypeLikeDeclaration(declaration) || declaration.name.name !== typeName) {
      continue;
    }
    const location = context.session.externalDeclarationLocations?.get(statement)
      ?? context.session.externalDeclarationLocations?.get(declaration);
    if (location) {
      return { declaration, filePath: location.filePath };
    }
  }

  if (preferredAmbientFilePath) {
    const declaration = findAmbientTypeDeclaration(
      context.session.ambientDeclarations ?? [],
      typeName,
      context.session.ambientDeclarationLocations,
      preferredAmbientFilePath
    );
    const location = declaration && ambientDeclarationLocationForSymbol(context.session, declaration.name, typeName);
    if (declaration && location && preferredAmbientDeclarationScore(location.filePath, preferredAmbientFilePath) < Number.POSITIVE_INFINITY) {
      return { declaration, filePath: await preferVirtualRuntimeDeclarationFilePath(location.filePath, context) };
    }
  }

  const roots = effectiveSourceRoots(context.sourceRoots, currentFilePath);
  const resolved = await resolveTopLevelDeclarationAcrossFiles({
    ast: context.session.ast,
    name: typeName,
    currentFilePath,
    predicate: isTypeLikeDeclaration,
    includeRuntime: true,
    ...(context.vfs ? { vfs: context.vfs } : {}),
    ...(context.importMappings ? { importMappings: context.importMappings } : {}),
    ...(context.baseUrl ? { baseUrl: context.baseUrl } : {}),
    sourceRoots: roots,
    ...(context.getSessionForFilePath
      ? { getSessionForFilePath: context.getSessionForFilePath }
      : {})
  });

  if (!resolved) {
    const nodeModuleResolved = await resolveImportedNodeModuleTypeDefinition(context, typeName);
    if (nodeModuleResolved) {
      return nodeModuleResolved;
    }

    const ambientDeclaration = findAmbientTypeDeclaration(
      context.session.ambientDeclarations ?? [],
      typeName,
      context.session.ambientDeclarationLocations,
      preferredAmbientFilePath
    );
    if (!ambientDeclaration) {
      return null;
    }
    const ambientLocation = ambientDeclarationLocationForSymbol(
      context.session,
      ambientDeclaration.name,
      typeName
    );
    return {
      declaration: ambientDeclaration,
      filePath: await preferVirtualRuntimeDeclarationFilePath(
        ambientLocation?.filePath ?? getDomDeclarationFilePath(),
        context
      )
    };
  }

  const resolvedFilePath = resolved.filePath === ""
    ? await getEcmaScriptRuntimeDeclarationFilePath()
    : resolved.filePath;
  return {
    declaration: resolved.filePath === "" && resolved.declaration instanceof InterfaceStatement
      ? findMergedInterfaceStatementInProgram(getEcmaScriptRuntimeProgram(), typeName) ?? resolved.declaration
      : resolved.declaration,
    filePath: await preferVirtualRuntimeDeclarationFilePath(resolvedFilePath, context)
  };
}

async function resolveImportedNodeModuleTypeDefinition(
  context: ResolveContext,
  typeName: string
): Promise<{ declaration: TypeLikeDeclaration; filePath: string } | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  for (const statement of context.session.ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }

    const importStatement = statement as ImportStatement;
    const importPath = importStatement.from.value;
    if (importPath.startsWith(".") || importPath.startsWith("/")) {
      continue;
    }

    const typings = await getNodeModuleTypings(currentFilePath, importPath, { vfs: context.vfs });
    if (!typings) {
      continue;
    }

    for (const entry of typings.declarationEntries) {
      const declaration = unwrapExportedDeclaration(entry.statement) ?? entry.statement;
      if (declaration instanceof ClassStatement) {
        const classDeclaration = declaration as ClassStatement;
        if (classDeclaration.name.name !== typeName) {
          continue;
        }
        return {
          declaration: classDeclaration,
          filePath: entry.typingsPath
        };
      }
      if (declaration instanceof InterfaceStatement) {
        const interfaceDeclaration = declaration as InterfaceStatement;
        if (interfaceDeclaration.name.name !== typeName) {
          continue;
        }
        return {
          declaration: interfaceDeclaration,
          filePath: entry.typingsPath
        };
      }
    }
  }

  return null;
}

export function findAmbientTypeDeclaration(
  declarations: Statement[],
  typeName: string,
  declarationLocations?: ReadonlyMap<Statement, { filePath: string }>,
  preferredFilePath?: string
): TypeLikeDeclaration | null {
  let fallbackMatch: TypeLikeDeclaration | null = null;
  let bestPreferredMatch: { declaration: TypeLikeDeclaration; score: number } | null = null;
  for (const statement of declarations) {
    const unwrapped = unwrapExportedDeclaration(statement) ?? statement;
    if (unwrapped instanceof ClassStatement || unwrapped instanceof InterfaceStatement) {
      const declaration = unwrapped as TypeLikeDeclaration;
      if (declaration.name.name === typeName) {
        if (preferredFilePath) {
          const location = declarationLocations?.get(statement) ?? declarationLocations?.get(unwrapped);
          const score = location?.filePath
            ? preferredAmbientDeclarationScore(location.filePath, preferredFilePath)
            : Number.POSITIVE_INFINITY;
          if (!bestPreferredMatch || score < bestPreferredMatch.score) {
            bestPreferredMatch = { declaration, score };
          }
        }
        fallbackMatch ??= declaration;
      }
    }
  }
  if (bestPreferredMatch && bestPreferredMatch.score !== Number.POSITIVE_INFINITY) {
    return bestPreferredMatch.declaration;
  }
  return fallbackMatch;
}

export function findAmbientTypeDeclarationOfKind(
  declarations: Statement[],
  typeName: string,
  kind: TypeLikeDeclaration["kind"],
  declarationLocations?: ReadonlyMap<Statement, { filePath: string }>,
  preferredFilePath?: string
): TypeLikeDeclaration | null {
  let fallbackMatch: TypeLikeDeclaration | null = null;
  let bestPreferredMatch: { declaration: TypeLikeDeclaration; score: number } | null = null;
  for (const statement of declarations) {
    const unwrapped = unwrapExportedDeclaration(statement) ?? statement;
    if (unwrapped.kind !== kind) {
      continue;
    }
    const declaration = unwrapped as TypeLikeDeclaration;
    if (declaration.name.name !== typeName) {
      continue;
    }
    if (preferredFilePath) {
      const location = declarationLocations?.get(statement) ?? declarationLocations?.get(unwrapped);
      const score = location?.filePath
        ? preferredAmbientDeclarationScore(location.filePath, preferredFilePath)
        : Number.POSITIVE_INFINITY;
      if (!bestPreferredMatch || score < bestPreferredMatch.score) {
        bestPreferredMatch = { declaration, score };
      }
    }
    fallbackMatch ??= declaration;
  }
  if (bestPreferredMatch && bestPreferredMatch.score !== Number.POSITIVE_INFINITY) {
    return bestPreferredMatch.declaration;
  }
  return fallbackMatch;
}

export async function resolveAmbientTypeDefinitionOfKind(
  context: ResolveContext,
  typeName: string,
  kind: TypeLikeDeclaration["kind"],
  preferredFilePath?: string
): Promise<{ declaration: TypeLikeDeclaration; filePath: string } | null> {
  const ambientDeclaration = findAmbientTypeDeclarationOfKind(
    context.session.ambientDeclarations ?? [],
    typeName,
    kind,
    context.session.ambientDeclarationLocations,
    preferredFilePath
  );
  if (!ambientDeclaration) {
    return null;
  }
  const ambientLocation = ambientDeclarationLocationForSymbol(
    context.session,
    ambientDeclaration.name,
    typeName
  );
  return {
    declaration: ambientDeclaration,
    filePath: await preferVirtualRuntimeDeclarationFilePath(
      ambientLocation?.filePath ?? getDomDeclarationFilePath(),
      context
    )
  };
}

function preferredAmbientDeclarationScore(candidateFilePath: string, preferredFilePath: string): number {
  if (candidateFilePath === preferredFilePath) {
    return 0;
  }
  if (dirname(candidateFilePath) === dirname(preferredFilePath)) {
    return 1;
  }
  const candidatePackageRoot = ambientPackageRoot(candidateFilePath);
  const preferredPackageRoot = ambientPackageRoot(preferredFilePath);
  if (candidatePackageRoot && preferredPackageRoot && candidatePackageRoot === preferredPackageRoot) {
    return 2;
  }
  return 3;
}

function ambientPackageRoot(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  const atTypesMatch = normalized.match(/^(.*\/node_modules\/@types\/[^/]+)/);
  if (atTypesMatch?.[1]) {
    return atTypesMatch[1];
  }
  const packageMatch = normalized.match(/^(.*\/node_modules\/[^/]+)/);
  return packageMatch?.[1] ?? null;
}

export async function resolveTypeAliasDefinitionAcrossFiles(
  context: ResolveContext,
  typeName: string
): Promise<{ declaration: TypeAliasStatement; filePath: string } | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  const roots = effectiveSourceRoots(context.sourceRoots, currentFilePath);
  const resolved = await resolveTopLevelDeclarationAcrossFiles({
    ast: context.session.ast,
    name: typeName,
    currentFilePath,
    predicate: (statement): statement is TypeAliasStatement => statement instanceof TypeAliasStatement,
    includeRuntime: true,
    sourceRoots: roots,
    ...(context.getSessionForFilePath
      ? { getSessionForFilePath: context.getSessionForFilePath }
      : {})
  });

  if (!resolved) {
    return null;
  }

  return {
    declaration: resolved.declaration,
    filePath: resolved.filePath === "" ? await getEcmaScriptRuntimeDeclarationFilePath() : resolved.filePath
  };
}

function typeTextOffsetAtPosition(
  text: string,
  range: { start: { line: number; character: number }; end: { line: number; character: number } },
  line: number,
  character: number
): number | null {
  if (!containsPosition(range, { line, character })) {
    return null;
  }
  if (range.start.line === range.end.line) {
    return Math.max(0, Math.min(text.length, character - range.start.character));
  }
  let offset = 0;
  let currentLine = range.start.line;
  let currentCharacter = range.start.character;
  while (offset < text.length) {
    if (currentLine === line && currentCharacter === character) {
      return offset;
    }
    if (text[offset] === "\n") {
      currentLine += 1;
      currentCharacter = 0;
    } else {
      currentCharacter += 1;
    }
    offset += 1;
  }
  if (currentLine === line && currentCharacter === character) {
    return offset;
  }
  return null;
}

function positionAtTypeTextOffset(
  text: string,
  range: { start: { line: number; character: number } },
  offset: number
): { line: number; character: number } {
  let line = range.start.line;
  let character = range.start.character;
  const clampedOffset = Math.max(0, Math.min(offset, text.length));
  for (let index = 0; index < clampedOffset; index += 1) {
    if (text[index] === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
  }
  return { line, character };
}

// Key declarations by their bound identifiers. The same spelling can occur
// in another scope, in a different branch of an object, or in a comment.
interface LocalTypeSources {
  bindings: Map<Identifier, Identifier>;
  annotations: Map<Identifier, Identifier>;
  interfaces: Map<Identifier, InterfaceStatement>;
  fields: Map<Identifier, { declaration: InterfaceStatement; field: InterfacePropertyMember }>;
}

const localSources = new WeakMap<Analysis, LocalTypeSources>();

function localTypeSources({ session: { analysis, ast } }: ResolveContext) {
  if (!ast || !analysis) return null;
  const cached = localSources.get(analysis);
  if (cached) return cached;
  const sources: LocalTypeSources = { bindings: new Map(), annotations: new Map(), interfaces: new Map(), fields: new Map() };
  for (const { identifier, symbol } of analysis.getIdentifierResolutions()) {
    if (symbol.node instanceof Identifier) sources.bindings.set(identifier, symbol.node);
  }
  walkAst(ast, node => {
    if (node instanceof InterfaceStatement) {
      sources.interfaces.set(node.name, node);
      for (const field of node.members) {
        if (field instanceof InterfacePropertyMember) sources.fields.set(field.name, { declaration: node, field });
      }
    } else if (node instanceof TypeAliasStatement) {
      sources.annotations.set(node.name, node.targetType);
    } else if ((node instanceof FunctionParameter || node instanceof VarStatement) &&
               node.name instanceof Identifier && node.typeAnnotation) {
      sources.annotations.set(node.name, node.typeAnnotation);
    }
  });
  localSources.set(analysis, sources);
  return sources;
}

export function localBinding(context: ResolveContext, use: Identifier): Identifier | undefined {
  return localTypeSources(context)?.bindings.get(use);
}

// A literal key owns the characters between its quotes. A computed
// identifier instead denotes a variable and must keep its own binding.
export function fieldKey(property: MemberExpression["property"], computed?: boolean) {
  if (property instanceof Identifier && !computed) {
    const range = nodeRange(property);
    return range && { name: property.name, range };
  }
  if (!(property instanceof StringLiteral) || !property.firstToken?.stringQuote) return null;
  const range = nodeRange(property);
  if (!range || range.start.line !== range.end.line) return null;
  return {
    name: property.value,
    range: {
      start: { line: range.start.line, character: range.start.character + 1 },
      end: { line: range.end.line, character: range.end.character - 1 }
    }
  };
}

export function localInterfaceProperty(context: ResolveContext, receiver: MemberExpression) {
  const sources = localTypeSources(context);
  if (!sources) return null;
  if (receiver.property instanceof Identifier && !receiver.computed) {
    const owner = sources.bindings.get(receiver.property);
    return owner && sources.fields.get(owner);
  }
  if (!(receiver.object instanceof Identifier) || !(receiver.property instanceof StringLiteral)) return null;
  const binding = sources.bindings.get(receiver.object);
  const annotation = binding && sources.annotations.get(binding);
  const owner = annotation && sources.bindings.get(annotation);
  const declaration = owner && sources.interfaces.get(owner);
  const name = receiver.property.value;
  const field = declaration?.members.find(item => item.name.name === name);
  return declaration && field instanceof InterfacePropertyMember ? { declaration, field } : null;
}

// Inline annotations are single AST identifiers. Keep the original token
// positions, including comments and whitespace, for the life of this AST.
const inlineTokens = new WeakMap<Identifier, Token[]>();

function inlineFieldToken(tokens: Token[], path: string[]) {
  let depth = 0;
  let level = 1;
  let found: Token | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type === TokenType.SYMBOL) {
      if (token.value === "{" || token.value === "(" || token.value === "[") depth++;
      if (token.value === "}" || token.value === ")" || token.value === "]") {
        depth--;
        if (depth < level) break;
      }
      continue;
    }
    if (depth !== level || token.type !== TokenType.IDENTIFIER || token.value !== path[path.length - level]) continue;
    const next = tokens[i + 1]?.value === "?" ? i + 2 : i + 1;
    if (tokens[next]?.value !== ":") continue;
    if (level < path.length) {
      if (tokens[next + 1]?.value !== "{") return null;
      level++;
      i = next;
    } else {
      if (found) return null;
      found = token;
    }
  }
  return found;
}

export function inlineFieldRange(context: ResolveContext, access: MemberExpression): NodeRange | null {
  const sources = localTypeSources(context);
  if (!sources) return null;
  const path: string[] = [];
  let annotation: Identifier | undefined;
  let current = access;
  for (;;) {
    const key = fieldKey(current.property, current.computed);
    if (key) {
      path.push(key.name);
    } else if (!current.computed || !(context.session.analysis?.getExpressionType(current.object) instanceof ArrayType)) {
      return null;
    }
    const parent = current.object;
    if (parent instanceof Identifier) {
      const owner = sources.bindings.get(parent);
      annotation = owner && sources.annotations.get(owner);
      const alias = annotation && sources.bindings.get(annotation);
      if (alias) annotation = sources.annotations.get(alias);
      break;
    }
    if (!(parent instanceof MemberExpression)) return null;
    annotation = localInterfaceProperty(context, parent)?.field.typeAnnotation;
    if (annotation) break;
    current = parent;
  }
  return inlinePathRange(context, annotation, path);
}

function inlinePathRange(context: ResolveContext, annotation: Identifier | undefined, path: string[]): NodeRange | null {
  const source = context.session.source;
  if (!source || !annotation || annotation.firstToken?.value !== "{") return null;
  const start = annotation.firstToken.range.start;
  const end = annotation.lastToken?.range.end;
  if (!end) return null;
  let tokens = inlineTokens.get(annotation);
  if (!tokens) {
    try {
      tokens = tokenize(source.slice(start.offset, end.offset));
    } catch {
      return null;
    }
    inlineTokens.set(annotation, tokens);
  }
  const token = inlineFieldToken(tokens, path);
  if (!token) return null;
  const position = (point: SourcePosition) => ({
    line: start.line + point.line,
    character: point.column + (point.line === 0 ? start.column : 0)
  });
  return { start: position(token.range.start), end: position(token.range.end) };
}

// A literal key and a member access use the same path through the declared
// type. Resolve only explicit local annotations, never a shape by spelling.
export function literalFieldRange(context: ResolveContext, annotation: Identifier, keys: string[]): NodeRange | null {
  const sources = localTypeSources(context);
  if (!sources) return null;
  const owner = sources.bindings.get(annotation);
  const declaration = owner && sources.interfaces.get(owner);
  if (declaration) {
    const field = declaration.members.find(item => item.name.name === keys[0]);
    if (!(field instanceof InterfacePropertyMember)) return null;
    return keys.length === 1 ? nodeRange(field.name)
      : literalFieldRange(context, field.typeAnnotation, keys.slice(1));
  }
  return inlinePathRange(context, owner ? sources.annotations.get(owner) : annotation, [...keys].reverse());
}

function makeSyntheticTypeIdentifier(
  source: Identifier,
  name: string,
  startOffset: number,
  endOffset: number
): Identifier {
  const sourceRange = nodeRange(source)!;
  const start = positionAtTypeTextOffset(source.name, sourceRange, startOffset);
  const end = positionAtTypeTextOffset(source.name, sourceRange, endOffset);
  const baseOffset = nodeStartOffset(source) ?? 0;
  const token = new Token(
    TokenType.IDENTIFIER,
    name,
    source.firstToken?.index ?? 0,
    new SourceRange(
      new SourcePosition(baseOffset + startOffset, start.line, start.character),
      new SourcePosition(baseOffset + endOffset, end.line, end.character)
    )
  );
  return {
    ...source,
    name,
    firstToken: token,
    lastToken: token
  };
}

function nestedTypeIdentifierAtOffset(
  identifier: Identifier,
  offset: number
): Identifier | null {
  const text = identifier.name;
  const sourceRange = nodeRange(identifier);
  if (!sourceRange) {
    return null;
  }
  const clampedOffset = Math.max(0, Math.min(offset, Math.max(0, text.length - 1)));

  const visit = (typeText: string, baseOffset: number): Identifier | null => {
    const optional = splitOptionalTypeSuffix(typeText);
    const normalized = stripEnclosingTypeParens(optional.typeName);
    const localOffset = clampedOffset - baseOffset;
    if (localOffset < 0 || localOffset > normalized.length) {
      return null;
    }

    const unionParts = splitTopLevelTypeText(normalized, "|");
    if (unionParts.length > 1) {
      let cursor = 0;
      for (const part of unionParts) {
        const partStart = normalized.indexOf(part, cursor);
        if (partStart < 0) {
          continue;
        }
        const nested = visit(part, baseOffset + partStart);
        if (nested) {
          return nested;
        }
        cursor = partStart + part.length;
      }
    }

    const intersectionParts = splitTopLevelTypeText(normalized, "&");
    if (intersectionParts.length > 1) {
      let cursor = 0;
      for (const part of intersectionParts) {
        const partStart = normalized.indexOf(part, cursor);
        if (partStart < 0) {
          continue;
        }
        const nested = visit(part, baseOffset + partStart);
        if (nested) {
          return nested;
        }
        cursor = partStart + part.length;
      }
    }

    const genericStart = findTopLevelTypeCharacter(normalized, "<");
    if (genericStart >= 0) {
      const genericEnd = findMatchingTypeDelimiter(normalized, genericStart, "<", ">");
      if (genericEnd > genericStart) {
        if (localOffset < genericStart) {
          const trailingWhitespace = normalized.slice(0, genericStart).match(/\s*$/)?.[0].length ?? 0;
          const baseEnd = genericStart - trailingWhitespace;
          const baseIdentifier = identifierFromQualifiedTypeText(
            normalized.slice(0, baseEnd),
            baseOffset,
            localOffset
          );
          if (baseIdentifier) {
            return baseIdentifier;
          }
        }
        if (localOffset > genericStart && localOffset < genericEnd) {
          const argumentBody = normalized.slice(genericStart + 1, genericEnd);
          const argumentsList = splitTopLevelDelimitedTypeText(argumentBody);
          let cursor = 0;
          for (const argument of argumentsList) {
            const argumentStart = argumentBody.indexOf(argument, cursor);
            if (argumentStart < 0) {
              continue;
            }
            const nested = visit(argument, baseOffset + genericStart + 1 + argumentStart);
            if (nested) {
              return nested;
            }
            cursor = argumentStart + argument.length;
          }
        }
      }
    }

    return identifierFromQualifiedTypeText(normalized, baseOffset, localOffset);
  };

  const identifierFromQualifiedTypeText = (
    typeText: string,
    baseOffset: number,
    localOffset: number
  ): Identifier | null => {
    const isIdentifierCharacter = (value: string | undefined) => !!value && /[A-Za-z0-9_$]/.test(value);
    let start = localOffset;
    let end = localOffset;
    while (start > 0 && isIdentifierCharacter(typeText[start - 1])) {
      start -= 1;
    }
    while (end < typeText.length && isIdentifierCharacter(typeText[end])) {
      end += 1;
    }
    if (start === end) {
      return null;
    }

    let qualifiedStart = start;
    while (qualifiedStart > 1 && typeText[qualifiedStart - 1] === ".") {
      let previousStart = qualifiedStart - 1;
      while (previousStart > 0 && isIdentifierCharacter(typeText[previousStart - 1])) {
        previousStart -= 1;
      }
      if (previousStart === qualifiedStart - 1) {
        break;
      }
      qualifiedStart = previousStart;
    }

    const memberName = typeText.slice(start, end).trim();
    const importTypeMatch = typeText
      .slice(0, qualifiedStart)
      .match(/(?:^|[^\w$])(?:typeof\s+)?import\s*\(\s*["']([^"']+)["']\s*\)\s*\.\s*$/);
    if (importTypeMatch && memberName) {
      const qualifiedName = typeText.slice(qualifiedStart, end).trim();
      return makeSyntheticTypeIdentifier(
        identifier,
        `import("${importTypeMatch[1]}").${qualifiedName}`,
        baseOffset + start,
        baseOffset + end
      );
    }

    const name = typeText.slice(qualifiedStart, end).trim();
    if (!name) {
      return null;
    }
    return makeSyntheticTypeIdentifier(identifier, name, baseOffset + start, baseOffset + end);
  };

  return visit(text, 0);
}

export function findTypeIdentifierAtPosition(
  value: Program | null,
  line: number,
  character: number
): Identifier | null {
  let best: Identifier | null = null;
  let bestSize = Number.POSITIVE_INFINITY;

  const considerIdentifier = (identifier: Identifier): void => {
    const range = nodeRange(identifier);
    const position = { line, character };
    if (!range || !containsPosition(range, position) || comparePosition(position, range.end) >= 0) {
      return;
    }
    const textOffset = typeTextOffsetAtPosition(identifier.name, range, line, character);
    const nestedIdentifier = textOffset !== null
      ? nestedTypeIdentifierAtOffset(identifier, textOffset)
      : null;
    if (nestedIdentifier) {
      identifier = nestedIdentifier;
    }
    const candidateRange = nodeRange(identifier);
    if (!candidateRange) {
      return;
    }
    const size =
      (candidateRange.end.line - candidateRange.start.line) * 100_000 +
      (candidateRange.end.character - candidateRange.start.character);
    if (size <= bestSize) {
      best = identifier;
      bestSize = size;
    }
  };

  if (value) visitTypeAnnotations(value, considerIdentifier);
  return best;
}

export function findMemberExpressionAtPosition(
  program: Program,
  line: number,
  character: number
): MemberExpression | null {
  return findBestMatchAtPosition(program, { line, character }, (node) => {
    if (node instanceof PropertyReferenceExpression) {
      const propertyReference = node as PropertyReferenceExpression;
      const propertyRange = nodeRange(propertyReference.property);
      return propertyRange
        ? {
            range: propertyRange,
            build: () => memberExpressionFromPropertyReference(propertyReference)
          }
        : null;
    }
    if (node instanceof MemberExpression) {
      const member = node as MemberExpression;
      const propertyRange = fieldKey(member.property, member.computed)?.range;
      return propertyRange ? { range: propertyRange, build: () => member } : null;
    }
    return null;
  });
}

export function findClassMemberDeclarationAtPosition(
  program: Program,
  line: number,
  character: number
): { className: string; member: ClassMemberInfo } | null {
  for (const statement of program.body) {
    const classStatement = unwrapExportedDeclaration(statement) ?? statement;
    if (!(classStatement instanceof ClassStatement)) continue;
    for (const parameter of classPropertyParameters(classStatement)) {
      const member = classMemberInfoByName(classStatement, bindingNameText(parameter.name));
      if (!member || !containsPosition(member.range, { line, character })) {
        continue;
      }
      return {
        className: classStatement.name.name,
        member
      };
    }
    for (const classMember of classStatement.members) {
      const member = classMemberInfoByName(classStatement, classMember.name.name);
      if (!member || !containsPosition(member.range, { line, character })) {
        continue;
      }
      return {
        className: classStatement.name.name,
        member
      };
    }
  }

  return null;
}

// A forwarded enum can have a different name in every file. Compare the
// bound identifier itself so an unrelated enum with the same keys stays local.
export function resolveEnumMemberSymbol(
  context: ResolveContext,
  access: MemberExpression | null
): CanonicalMemberSymbol | null {
  const origin = access?.object instanceof Identifier
    ? context.session.importedSymbols?.get(access.object.name)?.declarationOrigin
    : undefined;
  const statements = origin ? [origin.statement] : context.session.ast?.body ?? [];
  // A symbol lookup can walk all identifier resolutions. Defer that work
  // until the receiver or the current module actually provides an enum.
  let match: AnalysisSymbolMatch | null | undefined;
  for (const statement of statements) {
    const declaration = unwrapExportedDeclaration(statement);
    if (!(declaration instanceof EnumStatement)) continue;
    if (match === undefined) {
      match = context.session.analysis?.getSymbolAt(context.line, context.character) ?? null;
      if (access && match?.symbol.kind !== "variable") return null;
    }
    const member = declaration.members.find(item => {
      if (item.name === match?.symbol.node) return true;
      // The binder hoists enum members, so declaration positions may not
      // have a visible symbol with a nonnegative declaration offset.
      const range = !access && nodeRange(item.name);
      return range && containsPosition(range, context);
    });
    if (!member) continue;
    const range = nodeRange(member.name);
    const filePath = origin?.filePath ?? uriToFilePath(context.uri);
    if (!range || !filePath) return null;
    return { className: declaration.name.name, memberName: member.name.name, enumMember: true, filePath, range };
  }
  return null;
}

function extensionSymbol(declaration: Statement, filePath: string): CanonicalMemberSymbol | null {
  if (!(declaration instanceof FunctionStatement || declaration instanceof VarStatement) ||
      !declaration.receiverType || !(declaration.name instanceof Identifier)) return null;
  const range = nodeRange(declaration.name);
  return range && {
    className: declaration.receiverType.name, memberName: declaration.name.name,
    filePath, range, extension: declaration instanceof FunctionStatement ? "method" : "property"
  };
}

export async function resolveCanonicalMemberSymbol(
  context: ResolveContext,
  knownAccess?: MemberExpression
): Promise<CanonicalMemberSymbol | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }

  // Reference search has already collected the matching accesses.
  // Only a raw cursor position can be on a declaration instead.
  if (!knownAccess) {
    const filePath = uriToFilePath(context.uri);
    if (!filePath) return null;
    for (const statement of context.session.ast.body) {
      const symbol = extensionSymbol(unwrapExportedDeclaration(statement) ?? statement, filePath);
      if (symbol && containsPosition(symbol.range, context)) return symbol;
    }
    for (const binding of importBindings(context.session.ast.body)) {
      if (binding.kind !== "named" || binding.importedNode !== binding.localNode) continue;
      const range = nodeRange(binding.importedNode);
      if (!range || !containsPosition(range, context)) continue;
      const origin = context.session.importedSymbols?.get(binding.localName)?.declarationOrigin;
      if (origin) return extensionSymbol(origin.statement, origin.filePath);
    }
    const symbol = context.session.analysis.getSymbolAt(context.line, context.character)?.symbol;
    const position = symbol?.implicitReceiver && !symbol.implicitReceiverExtensionReceiver
      ? nodeRange(symbol.node)?.start ?? context : context;
    const declaration = findClassMemberDeclarationAtPosition(context.session.ast, position.line, position.character);
    if (declaration) {
      return {
        className: declaration.className,
        memberName: declaration.member.memberName,
        filePath,
        range: declaration.member.range
      };
    }
  }

  const memberExpression = knownAccess ?? findMemberExpressionAtPosition(
    context.session.ast,
    context.line,
    context.character
  );
  const enumMember = resolveEnumMemberSymbol(context, memberExpression);
  if (enumMember) return enumMember;
  // The checker records the chosen extension receiver for both bare calls
  // inside receiver blocks and explicit accesses, including cascades.
  const analysis = context.session.analysis;
  const implicit = memberExpression ? undefined : analysis.getSymbolAt(context.line, context.character)?.symbol;
  const extensionReceiver = memberExpression && !memberExpression.computed
    ? analysis.getImplicitReceiverExtensionIdentifiers().get(memberExpression.property)
    : implicit?.implicitReceiverExtensionReceiver;
  const extensionName = memberExpression?.property instanceof Identifier
    ? memberExpression.property.name : implicit?.name;
  if (extensionReceiver && extensionName) {
    const owner = await resolveInScopeExtensionMemberDeclarationAcrossFiles(context, extensionReceiver, extensionName);
    if (owner) return extensionSymbol(owner.declaration, owner.filePath);
  }
  if (!memberExpression) return null;
  const key = fieldKey(memberExpression.property, memberExpression.computed);
  if (!key) return null;

  const receiver = context.session.analysis.getExpressionTypes().get(memberExpression.object);
  const objectType = receiver && removeNullishFromType(receiver);
  if (!objectType || (!(objectType instanceof NamedType) && !(objectType instanceof ArrayType))) {
    return null;
  }

  const resolvedClassName = objectType instanceof ArrayType ? "Array" : objectType.name;
  const memberName = key.name;

  const classResolution = await resolveTypeDefinitionAcrossFiles(context, resolvedClassName);
  if (!classResolution) {
    return null;
  }

  if (memberExpression.computed && !(classResolution.declaration instanceof InterfaceStatement)) return null;
  const memberInfo = classMemberInfoByName(classResolution.declaration, memberName);
  if (!memberInfo) {
    // An inherited package member belongs to the base declaration, even if
    // a same-named extension is visible on another receiver in this file.
    const { externalDeclarations, externalDeclarationLocations } = context.session;
    if (!classResolution.filePath.endsWith(".d.ts") || !externalDeclarations || !externalDeclarationLocations) return null;
    const inherited = findExternalDeclarationMemberLocation(
      externalDeclarations, externalDeclarationLocations, resolvedClassName, memberName
    );
    return inherited && {
      className: resolvedClassName, memberName, filePath: inherited.typingsPath, range: inherited.range
    };
  }

  return {
    className: resolvedClassName,
    memberName,
    filePath: classResolution.filePath,
    interfaceMember: classResolution.declaration instanceof InterfaceStatement,
    range: memberInfo.range
  };
}

export function collectMemberExpressions(program: Program): MemberExpression[] {
  const expressions: MemberExpression[] = [];
  walkAst(program, (node) => {
    if (node instanceof MemberExpression) {
      expressions.push(node as MemberExpression);
    }
  });
  return expressions;
}
