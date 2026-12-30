import { NamedType, ArrayType } from "../analysis/types";
import {
  CallExpression, ExportStatement, FunctionStatement, Identifier, ImportStatement, InterfacePropertyMember,
  InterfaceStatement, MemberExpression, ObjectLiteral, ObjectProperty, type Program, VarStatement
} from "compiler/syntax/ast";
import { parseTypeNameShape, splitOptionalTypeSuffix, splitTopLevelTypeText } from "../analysis/typeNames";
import { ReferenceIndex } from "../analysis/referenceIndex";
import type { Analysis } from "../analysis/Analysis";
import { walkAst } from "compiler/syntax/traversal";
import { removeNullishFromType } from "../analysis/typeOperations";

import type { Location } from "vscode-languageserver/node.js";
import { dirname, resolve } from "compiler/utils/path";
import { loadProject, type ProjectFiles } from "compiler/project/project";
import type { CanonicalSymbol, ImportBinding, ReexportBinding, ResolveContext } from "./crossFileContext";
import {
  declarationRangeForName,
  effectiveSourceRoots,
  aliasAtPosition,
  importBindings,
  namedReexports,
  resolveImportTargetInContext,
  findImportBindingByLocalName,
  findTopLevelDeclarationByName,
  localReferencesFromContext,
  rangesEqual,
  resolveCanonicalSymbol,
  resolveReexportAt
} from "./crossFileContext";
import {
  type CanonicalMemberSymbol,
  collectMemberExpressions,
  fieldKey, inlineFieldRange, literalFieldRange, localBinding, localInterfaceProperty,
  resolveCanonicalMemberSymbol, resolveTypeDefinitionAcrossFiles
} from "./crossFileTypeResolution";
import { pathToUri, uriToFilePath } from "./importFixes";
import {
  getProjectIndex,
  getProjectSessionForFilePath,
  scanProjectMyFiles
} from "./projectAnalysis";
import { nodeRange, containsPosition, comparePosition, type NodeRange } from "./ranges";
import { projectExportResolver } from "./declarationResolver";
import { createAnalysisSession } from "./analysisSession";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { operatorLocation, operatorTargetAt } from "./operatorNavigation";

export async function* referenceSessions(context: ResolveContext, roots: string[], name: string, extraFile?: string,
  target?: string, projectFor = referenceProjects(context)) {
  const index = context.sourceRoots.length ? context.referenceIndex : undefined;
  const current = uriToFilePath(context.uri);
  const currentFile = current && resolve(current);
  const fallback = index ?? getProjectIndex(context.sourceRoots, context.vfs, context.importMappings);
  const required = target ? undefined : name;
  const load = async (path: string) => path === currentFile ? context.session
    : index ? index.getSessionForFilePath(path, required)
    : getProjectSessionForFilePath(path, context, required, fallback);
  const list = () => index ? index.scanMyFiles(name) : scanProjectMyFiles(roots, context.vfs, context.importMappings);
  const files = !target ? await list() : index
    ? await index.referenceCandidates(target, name, projectFor)
    : await new ReferenceIndex().candidates(target, name, list, load, projectFor);
  if (extraFile && !files.includes(extraFile)) files.push(extraFile);
  let currentSeen = false;
  for (const filePath of files) {
    const isCurrent = currentFile === filePath;
    if (isCurrent) currentSeen = true;
    const session = await load(filePath);
    if (session?.ast) yield { filePath, session, ast: session.ast };
  }
  if (!currentSeen && currentFile && context.session.ast) {
    yield { filePath: currentFile, session: context.session, ast: context.session.ast };
  }
}

// A workspace may contain multiple projects using the same bare alias.
// Resolve from the importing file, sharing directory lookups within this request.
function referenceProjects(context: ResolveContext) {
  const projects = new Map<string, ReturnType<typeof loadProject>>();
  const files: ProjectFiles = new Map<string, Promise<unknown>>();
  return async (path: string, from?: string): Promise<ResolveContext> => {
    if (from?.startsWith(".")) return context;
    const uri = pathToUri(path);
    if (uri === context.uri) return context;
    const dir = dirname(path);
    let pending = projects.get(dir);
    if (!pending) {
      pending = loadProject(dir, context.vfs, files);
      projects.set(dir, pending);
    }
    const project = await pending;
    const { importMappings, baseUrl, ...shared } = context;
    return {
      ...shared,
      uri,
      ...(project?.importMappings ? { importMappings: project.importMappings } : {}),
      ...(project?.baseUrl ? { baseUrl: project.baseUrl } : {})
    };
  };
}

async function matchingImports(
  ast: Program, filePath: string, targetPath: string, name: string,
  projectFor: ReturnType<typeof referenceProjects>, runtimeOnly = false
): Promise<{ imports: ImportBinding[]; exports: ReexportBinding[] }> {
  const imports: ImportBinding[] = [];
  const exports: ReexportBinding[] = [];
  const resolved = new Map<string, boolean>();
  async function matches(from: string): Promise<boolean> {
    const cached = resolved.get(from);
    if (cached !== undefined) return cached;
    const importer = await projectFor(filePath, from);
    const path = await resolveImportTargetInContext(filePath, from, importer);
    let found = !!path && resolve(path) === resolve(targetPath);
    if (!found && path?.endsWith(".vx")) {
      const session = await getProjectSessionForFilePath(path, importer);
      const origin = session?.ast ? await projectExportResolver(importer)(session.ast, path, name, true) : null;
      found = !!origin && origin.name === name && resolve(origin.filePath) === resolve(targetPath);
    }
    resolved.set(from, found);
    return found;
  }
  for (const binding of importBindings(ast.body, runtimeOnly)) {
    if (binding.kind === "named" && binding.importedName === name && await matches(binding.from)) imports.push(binding);
  }
  for (const binding of namedReexports(ast.body, runtimeOnly)) {
    if (binding.local.name === name && await matches(binding.from)) exports.push(binding);
  }
  return { imports, exports };
}

async function analyzedForReferences(
  session: ResolveContext["session"], ast: Program, importer: ResolveContext
): Promise<ResolveContext["session"]> {
  if (session.importedSymbols?.size || session.source === undefined || !ast.body.some(node => node instanceof ImportStatement)) {
    return session;
  }
  const open = await importer.getOpenAnalysis?.(importer.uri);
  if (open?.source === session.source && open.analysis) return open;
  const source = session.source;
  const build = async () => importer.getClosedAnalysis
    ? importer.getClosedAnalysis(importer.uri, source)
    : createAnalysisSession(source, await collectAllImportedDeclarations(ast, importer));
  const path = uriToFilePath(importer.uri);
  return path && importer.referenceIndex ? importer.referenceIndex.referenceAnalysis(path, session, build) : build();
}

function referencePrograms(
  context: ResolveContext, path: string, name: string, projectFor: ReturnType<typeof referenceProjects>
) {
  return referenceSessions(context, effectiveSourceRoots(context.sourceRoots, path), name, undefined, path, projectFor);
}

async function operatorReferences(
  context: ResolveContext, target: Location, name: string, includeDeclaration: boolean
): Promise<Location[]> {
  const path = uriToFilePath(target.uri);
  if (!path) return [];
  const projectFor = referenceProjects(context);
  // A comparison can select a differently spelled operator.
  const token = name === "operator==" || name === "operator<=>" ? "" : name.slice("operator".length);
  const uses: Location[] = [];
  for await (const { filePath, session, ast } of referencePrograms(context, path, token, projectFor)) {
    const uri = pathToUri(filePath);
    const importer = await projectFor(filePath);
    const candidate = await analyzedForReferences(session, ast, importer);
    const analysis = candidate.analysis;
    if (!analysis) continue;
    for (const { symbol, expression } of analysis.getOperatorResolutions()) {
      if (symbol.name !== name) continue;
      const owner = operatorLocation({ ...importer, session: candidate }, symbol.node);
      if (owner?.uri !== target.uri || !rangesEqual(owner.range, target.range)) continue;
      const range = analysis.operatorRange(expression);
      if (range) uses.push({ uri, range });
    }
  }
  uses.sort((a, b) => a.uri === b.uri ? comparePosition(a.range.start, b.range.start) : a.uri < b.uri ? -1 : 1);
  if (includeDeclaration) uses.unshift(target);
  return uses;
}

export async function resolveMemberReferencesAcrossFiles(
  context: ResolveContext,
  includeDeclaration: boolean,
  knownSymbol?: CanonicalMemberSymbol
): Promise<Location[]> {
  const memberSymbol = knownSymbol ?? await resolveCanonicalMemberSymbol(context);
  if (!memberSymbol) {
    return [];
  }

  const projectFor = referenceProjects(context);
  const locations: Location[] = [];
  const seen = new Set<string>();

  const addLocation = (uri: string, range: { start: { line: number; character: number }; end: { line: number; character: number } }) => {
    const key = `${uri}:${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    locations.push({ uri, range });
  };

  if (includeDeclaration) {
    addLocation(pathToUri(memberSymbol.filePath), memberSymbol.range);
  }

  for await (const candidate of referencePrograms(context, memberSymbol.filePath, memberSymbol.memberName, projectFor)) {
    const start = locations.length;
    const { filePath } = candidate;
    let { session, ast } = candidate;
    if (memberSymbol.extension) {
      const uri = pathToUri(filePath);
      if (resolve(filePath) !== resolve(memberSymbol.filePath)) {
        const { imports, exports } = await matchingImports(ast, filePath, memberSymbol.filePath, memberSymbol.memberName, projectFor, true);
        for (const exported of exports) {
          const range = nodeRange(exported.local);
          if (range) addLocation(uri, range);
        }
        if (!imports.length) continue;
        if (includeDeclaration) {
          for (const binding of imports) {
            const range = nodeRange(binding.importedNode);
            if (range) addLocation(uri, range);
          }
        }
      }
      // The workspace index parses files without their external declarations.
      // Only load dependencies for the owner and importers of this extension.
      session = await analyzedForReferences(session, ast, await projectFor(filePath));
      for (const [node, receiver] of session.analysis?.getImplicitReceiverExtensionIdentifiers() ?? []) {
        if (receiver !== memberSymbol.className || !(node instanceof Identifier) || node.name !== memberSymbol.memberName) continue;
        const range = nodeRange(node);
        if (range) addLocation(uri, range);
      }
      continue;
    }
    if (!memberSymbol.enumMember && !memberSymbol.interfaceMember && memberSymbol.filePath.endsWith(".vx")) {
      if (filePath === memberSymbol.filePath) {
        const { line, character } = memberSymbol.range.start;
        for (const use of session.analysis?.getReferenceRangesAt(line, character, false) ?? []) {
          addLocation(pathToUri(filePath), use);
        }
      } else {
        session = await analyzedForReferences(session, ast, await projectFor(filePath));
        if (!session.ast) continue;
        ast = session.ast;
      }
    }
    if (memberSymbol.interfaceMember) {
      const uri = pathToUri(filePath);
      const candidate = { ...await projectFor(filePath), session };
      for (const use of await matchingLiteralKeys(candidate, memberSymbol)) addLocation(uri, use);
      if (resolve(filePath) === resolve(memberSymbol.filePath)) {
        const local = localFieldAt({ ...candidate, ...memberSymbol.range.start });
        if (local) {
          for (const use of local.field.uses) addLocation(uri, use);
          continue;
        }
      }
    }
    if (memberSymbol.enumMember && resolve(filePath) === resolve(memberSymbol.filePath)) {
      // Include bare names in initializers as well as qualified accesses.
      for (const { symbol, identifier } of session.analysis?.getIdentifierResolutions() ?? []) {
        if (symbol.name !== memberSymbol.memberName) continue;
        const declaration = nodeRange(symbol.node);
        const range = nodeRange(identifier);
        if (declaration && range && rangesEqual(declaration, memberSymbol.range)) addLocation(pathToUri(filePath), range);
      }
      continue;
    }
    const members = collectMemberExpressions(ast).filter(member =>
      member.computed
        ? memberSymbol.interfaceMember && fieldKey(member.property, true)?.name === memberSymbol.memberName
        : member.property instanceof Identifier && member.property.name === memberSymbol.memberName);
    if (members.length === 0 || !session.analysis) continue;
    if (memberSymbol.enumMember) {
      // Workspace index sessions bind syntax without loading external types.
      // Follow each receiver's import, then require the actual bound receiver
      // at every use so a shadowing parameter is never renamed.
      const receivers = new Map(members.flatMap(member =>
        member.object instanceof Identifier ? [[member.object, member.property] as const] : []));
      const bindings = new Map([...importBindings(ast.body)].map(item => [item.localNode, item]));
      const matches = new Map<Identifier, boolean>();
      const importer = await projectFor(filePath);
      const lookup = projectExportResolver(importer);
      for (const { symbol, identifier } of session.analysis.getIdentifierResolutions()) {
        const property = receivers.get(identifier);
        const binding = symbol.node instanceof Identifier && bindings.get(symbol.node);
        if (!property || !binding || binding.kind !== "named") continue;
        let matched = matches.get(binding.localNode);
        if (matched === undefined) {
          const path = await resolveImportTargetInContext(filePath, binding.from, importer);
          const target = path ? await getProjectSessionForFilePath(path, importer) : null;
          const source = path && target?.ast ? await lookup(target.ast, path, binding.importedName) : null;
          matched = !!source && resolve(source.filePath) === resolve(memberSymbol.filePath)
            && source.name === memberSymbol.className;
          matches.set(binding.localNode, matched);
        }
        const range = matched && nodeRange(property);
        if (range) addLocation(pathToUri(filePath), range);
      }
      continue;
    }
    const expressionTypes = session.analysis.getExpressionTypes();
    // A class may have a different local name in every importer. Resolve
    // each receiver name once per session and compare declaration locations.
    const owners = new Map<string, boolean>();
    for (const member of members) {
      const receiver = expressionTypes.get(member.object);
      const objectType = receiver && removeNullishFromType(receiver);
      if (!objectType || (!(objectType instanceof NamedType) && !(objectType instanceof ArrayType))) {
        continue;
      }
      const objectClassName = objectType instanceof ArrayType ? "Array" : objectType.name;
      const range = fieldKey(member.property, member.computed)?.range;
      if (!range) {
        continue;
      }
      // Index access bypasses dot-only extension members.
      const ownerKey = member.computed ? "[" + objectClassName + "]" : objectClassName;
      let matches = owners.get(ownerKey);
      if (matches === undefined) {
        const owner = await resolveCanonicalMemberSymbol({
          ...await projectFor(filePath), session, ...range.start
        }, member);
        matches = !!owner && resolve(owner.filePath) === resolve(memberSymbol.filePath)
          && rangesEqual(owner.range, memberSymbol.range);
        owners.set(ownerKey, matches);
      }
      if (matches) addLocation(pathToUri(filePath), range);
    }
    // Merge implicit reads and explicit accesses without reordering importers.
    if (filePath === memberSymbol.filePath) {
      const local = locations.splice(start);
      local.sort((a, b) => comparePosition(a.range.start, b.range.start));
      locations.push(...local);
    }
  }

  if (memberSymbol.interfaceMember || memberSymbol.extension) {
    // Keep the declaration first and merge typed keys with ordinary uses in source order.
    const uses = locations.splice(includeDeclaration ? 1 : 0);
    uses.sort((a, b) => a.uri === b.uri ? comparePosition(a.range.start, b.range.start) : a.uri < b.uri ? -1 : 1);
    locations.push(...uses);
  }
  return locations;
}

interface FieldGroup {
  exportedOwner?: string;
  name: string;
  declaration: NodeRange;
  uses: NodeRange[];
}

interface LiteralKey {
  name: string;
  range: NodeRange;
  target: Identifier | { callee: Identifier; index: number };
}

interface FieldIndex {
  fields: FieldGroup[];
  literals: LiteralKey[];
}

const fieldsByAnalysis = new WeakMap<Analysis, FieldIndex>();

// An inline field has no standalone symbol in the binder. Use its exact
// declaration span as the identity, even across generic instantiations.
function fieldIndex(context: ResolveContext): FieldIndex | null {
  const { analysis, ast, source } = context.session;
  if (!analysis || !ast || !source) return null;
  const cached = fieldsByAnalysis.get(analysis);
  if (cached) return cached;
  const literals: LiteralKey[] = [];
  const groups = new Map<string, FieldGroup>();
  const add = (name: string, declaration: NodeRange | null, use: NodeRange | null, exportedOwner?: string) => {
    if (!declaration) return;
    const key = declaration.start.line + "." + declaration.start.character;
    let group = groups.get(key);
    if (!group) {
      group = { name, declaration, uses: [] };
      groups.set(key, group);
    }
    if (exportedOwner) group.exportedOwner = exportedOwner;
    if (use) group.uses.push(use);
  };
  const literal = (object: ObjectLiteral, target: LiteralKey["target"], path: string[]) => {
    for (const entry of object.properties) {
      if (!(entry instanceof ObjectProperty) || entry.shorthand) continue;
      const key = fieldKey(entry.key, entry.computed);
      if (!key) continue;
      const keys = [...path, key.name];
      const declaration = target instanceof Identifier ? literalFieldRange(context, target, keys) : null;
      if (declaration) add(key.name, declaration, key.range);
      else if (!path.length) literals.push({ ...key, target });
      if (target instanceof Identifier && entry.value instanceof ObjectLiteral) literal(entry.value, target, keys);
    }
  };
  const exported = new Set<string>();
  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement) || statement.from) continue;
    if (statement.declaration instanceof InterfaceStatement) exported.add(statement.declaration.name.name);
    for (const item of statement.specifiers ?? []) exported.add((item.local ?? item.exported).name);
  }
  walkAst(ast, node => {
    if (node instanceof InterfaceStatement) {
      for (const field of node.members) {
        if (field instanceof InterfacePropertyMember) {
          add(field.name.name, nodeRange(field.name), null, exported.has(node.name.name) ? node.name.name : undefined);
        }
      }
    } else if (node instanceof MemberExpression) {
      const key = fieldKey(node.property, node.computed);
      if (!key) return;
      const owner = localInterfaceProperty(context, node);
      const declaration = owner ? nodeRange(owner.field.name) : inlineFieldRange(context, node);
      add(key.name, declaration, key.range);
    } else if (node instanceof VarStatement && node.typeAnnotation && node.initializer instanceof ObjectLiteral) {
      literal(node.initializer, node.typeAnnotation, []);
    } else if (node instanceof CallExpression && node.callee instanceof Identifier) {
      for (const [index, argument] of node.args.entries()) {
        if (argument instanceof ObjectLiteral) literal(argument, { callee: node.callee, index }, []);
      }
    }
  });
  const fields = [...groups.values()];
  for (const field of fields) field.uses.sort((a, b) => comparePosition(a.start, b.start));
  const index = { fields, literals };
  fieldsByAnalysis.set(analysis, index);
  return index;
}

// A parameter annotation belongs to the function's module. In particular,
// a local import alias there need not be visible to any caller.
async function literalOwner(context: ResolveContext, key: LiteralKey): Promise<CanonicalMemberSymbol | null> {
  const target = key.target;
  let annotation: Identifier | undefined;
  if (target instanceof Identifier) {
    annotation = target;
  } else {
    const callee = nodeRange(target.callee);
    if (!callee) return null;
    const symbol = await resolveCanonicalSymbol({ ...context, ...callee.start });
    if (!symbol || !symbol.filePath.endsWith(".vx")) return null;
    if (symbol.filePath !== uriToFilePath(context.uri)) {
      const session = await getProjectSessionForFilePath(symbol.filePath, context);
      if (!session) return null;
      context = { ...await referenceProjects(context)(symbol.filePath), session };
    }
    const fn = context.session.ast && findTopLevelDeclarationByName(context.session.ast, symbol.name);
    if (!(fn instanceof FunctionStatement)) return null;
    const range = nodeRange(fn.name);
    if (!range || !rangesEqual(range, symbol.range)) return null;
    annotation = fn.parameters[target.index]?.typeAnnotation;
  }
  if (!annotation || !context.session.ast) return null;
  const types = splitTopLevelTypeText(splitOptionalTypeSuffix(annotation.name).typeName, "|")
    .filter(type => type !== "undefined" && type !== "null");
  if (types.length !== 1) return null;
  const { baseName, arrayDepth } = parseTypeNameShape(types[0]!);
  if (arrayDepth || (!findImportBindingByLocalName(context.session.ast.body, baseName)
    && !findTopLevelDeclarationByName(context.session.ast, baseName))) return null;
  const owner = await resolveTypeDefinitionAcrossFiles(context, baseName);
  if (!(owner?.declaration instanceof InterfaceStatement) || !owner.filePath.endsWith(".vx")) return null;
  const field = owner.declaration.members.find(item => item.name.name === key.name);
  const range = field instanceof InterfacePropertyMember ? nodeRange(field.name) : null;
  return range ? {
    className: baseName, memberName: key.name, filePath: owner.filePath, range, interfaceMember: true
  } : null;
}

async function matchingLiteralKeys(context: ResolveContext, symbol: CanonicalMemberSymbol): Promise<NodeRange[]> {
  const uses: NodeRange[] = [];
  // Resolve each distinct parameter once for this file, field and request.
  // Import aliases and shadowing make the callee spelling insufficient.
  const parameters = new Map<Identifier, Map<number, CanonicalMemberSymbol | null>>();
  for (const key of fieldIndex(context)?.literals ?? []) {
    if (key.name !== symbol.memberName) continue;
    const call = key.target instanceof Identifier ? undefined : key.target;
    const binding = call && localBinding(context, call.callee);
    let owner = binding && call ? parameters.get(binding)?.get(call.index) : undefined;
    if (owner === undefined) {
      owner = await literalOwner(context, key);
      if (binding && call) {
        const byIndex = parameters.get(binding) ?? new Map<number, CanonicalMemberSymbol | null>();
        byIndex.set(call.index, owner);
        parameters.set(binding, byIndex);
      }
    }
    if (owner && owner.filePath === symbol.filePath && rangesEqual(owner.range, symbol.range)) uses.push(key.range);
  }
  return uses;
}

export async function literalFieldAt(context: ResolveContext): Promise<{ symbol: CanonicalMemberSymbol; range: NodeRange } | null> {
  const key = fieldIndex(context)?.literals.find(item => containsPosition(item.range, context));
  if (!key) return null;
  const symbol = await literalOwner(context, key);
  return symbol ? { symbol, range: key.range } : null;
}

export function localFieldAt(context: ResolveContext): { field: FieldGroup; range: NodeRange } | null {
  for (const field of fieldIndex(context)?.fields ?? []) {
    const range = containsPosition(field.declaration, context) ? field.declaration
      : field.uses.find(use => containsPosition(use, context));
    if (range) return { field, range };
  }
  return null;
}

export async function resolveReferencesAcrossFiles(
  context: ResolveContext,
  includeDeclaration: boolean,
  rename = false
): Promise<Location[]> {
  const forwarded = await resolveReexportAt(context, true);
  if (forwarded) {
    if (forwarded.target.publicAlias) return exportReferences(context, forwarded.target, includeDeclaration, rename, []);
    const { filePath, range } = forwarded.target;
    const session = await getProjectSessionForFilePath(filePath, context);
    if (!session?.ast) return [];
    context = { ...await referenceProjects(context)(filePath), session, ...range.start };
  }
  const alias = aliasAtPosition(context);
  if (alias) {
    if (!alias.exported) return localReferencesFromContext(context, includeDeclaration);
    const local = nodeRange(alias.binding.localNode);
    if (!local) return [];
    context = { ...context, ...local.start };
  }
  const operator = !rename && operatorTargetAt(context);
  if (operator) return operatorReferences(context, operator.target, operator.name, includeDeclaration);
  const localField = localFieldAt(context)?.field;
  if (localField) {
    const filePath = uriToFilePath(context.uri);
    if (filePath && localField.exportedOwner) {
      return resolveMemberReferencesAcrossFiles(context, includeDeclaration, {
        className: localField.exportedOwner, memberName: localField.name,
        filePath, range: localField.declaration, interfaceMember: true
      });
    }
    const ranges = [...localField.uses];
    if (filePath) {
      ranges.push(...await matchingLiteralKeys(context, {
        className: "", memberName: localField.name, filePath, range: localField.declaration
      }));
      ranges.sort((a, b) => comparePosition(a.start, b.start));
    }
    if (includeDeclaration) ranges.unshift(localField.declaration);
    return ranges.map(range => ({ uri: context.uri, range }));
  }
  const literal = await literalFieldAt(context);
  const member = literal?.symbol ?? await resolveCanonicalMemberSymbol(context);
  if (member) {
    if (rename && !member.filePath.endsWith(".vx")) return [];
    return resolveMemberReferencesAcrossFiles(context, includeDeclaration, member);
  }

  const localFallbackReferences = localReferencesFromContext(context, includeDeclaration);
  const symbol = await resolveCanonicalSymbol(context, true);
  if (!symbol) {
    return localFallbackReferences;
  }

  const currentFile = uriToFilePath(context.uri);
  if (currentFile && resolve(currentFile) === resolve(symbol.filePath) && context.session.ast) {
    // A local declaration can shadow an export or import with the same spelling.
    if (alias?.exported) return [];
    const declaration = findTopLevelDeclarationByName(context.session.ast, symbol.name);
    const topLevel = declaration && declarationRangeForName(declaration, symbol.name);
    if (!topLevel || !rangesEqual(topLevel, symbol.range)) return localFallbackReferences;
  }

  return exportReferences(context, symbol, includeDeclaration, rename, localFallbackReferences);
}

async function exportReferences(
  context: ResolveContext, root: CanonicalSymbol, includeDeclaration: boolean, rename: boolean, localFallbackReferences: Location[]
): Promise<Location[]> {
  const projectFor = referenceProjects(context);
  const locations: Location[] = [];
  const seen = new Set<string>();

  const addLocation = (uri: string, range: { start: { line: number; character: number }; end: { line: number; character: number } }) => {
    const key = `${uri}:${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    locations.push({ uri, range });
  };

  // A rename stops at "as". Find References also visits consumers under
  // each public name. A cycle can revisit the same binding.
  const targets = [root];
  const visited = new Set<string>();
  for (const symbol of targets) {
    const key = symbol.filePath + "\0" + symbol.name;
    if (visited.has(key)) continue;
    visited.add(key);
    for await (const { filePath, session, ast } of referencePrograms(context, symbol.filePath, symbol.name, projectFor)) {
      const uri = pathToUri(filePath);

      if (resolve(filePath) === resolve(symbol.filePath)) {
        if (symbol.publicAlias) {
          if (includeDeclaration) addLocation(uri, symbol.range);
          continue;
        }
        const declaration = findTopLevelDeclarationByName(ast, symbol.name);
        const declarationRange = declaration ? declarationRangeForName(declaration, symbol.name) : null;
        if (!declarationRange || !session.analysis) {
          for (const location of localFallbackReferences) {
            addLocation(location.uri, location.range);
          }
          continue;
        }

        const references = session.analysis.getReferenceRangesAt(
          declarationRange.start.line,
          declarationRange.start.character,
          includeDeclaration
        );
        for (const range of references) {
          addLocation(uri, range);
        }
        continue;
      }

      const { imports, exports } = await matchingImports(ast, filePath, symbol.filePath, symbol.name, projectFor);
      for (const { local, exported } of exports) {
        const range = nodeRange(local);
        if (range) addLocation(uri, range);
        if (rename || local === exported) continue;
        const alias = nodeRange(exported);
        if (alias) targets.push({ name: exported.name, range: alias, filePath, publicAlias: true });
      }
      for (const binding of imports) {
        if (binding.importedNode !== binding.localNode) {
          const exported = nodeRange(binding.importedNode);
          if (exported) addLocation(uri, exported);
          if (rename) continue;
        }
        const position = nodeRange(binding.localNode)?.start;
        if (!position || !session.analysis) continue;
        for (const range of session.analysis.getReferenceRangesAt(position.line, position.character, includeDeclaration)) {
          addLocation(uri, range);
        }
      }
    }
  }

  if (!includeDeclaration) {
    return locations.filter((location) => !(
      location.uri === pathToUri(root.filePath) && rangesEqual(location.range, root.range)
    ));
  }

  return locations;
}
