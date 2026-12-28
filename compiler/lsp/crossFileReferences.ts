import { NamedType, ArrayType } from "../analysis/types";
import { Identifier } from "compiler/ast/ast";

import type { Location } from "vscode-languageserver/node.js";
import { dirname, resolve } from "compiler/utils/path";
import { loadProject } from "compiler/project";
import type { ResolveContext } from "./crossFileContext";
import {
  declarationRangeForName,
  effectiveSourceRoots,
  aliasAtPosition,
  importBindings,
  resolveImportTargetInContext,
  findTopLevelDeclarationByName,
  localReferencesFromContext,
  rangesEqual,
  resolveCanonicalSymbol
} from "./crossFileContext";
import {
  collectMemberExpressions,
  resolveCanonicalMemberSymbol
} from "./crossFileTypeResolution";
import { pathToUri, uriToFilePath } from "./importFixes";
import {
  getProjectIndex,
  getProjectSessionForFilePath,
  scanProjectMyFiles
} from "./projectAnalysis";
import { nodeRange } from "./ranges";
import { projectExportResolver } from "./declarationResolver";

async function* referenceSessions(context: ResolveContext, roots: string[], name: string) {
  const files = await scanProjectMyFiles(roots, context.vfs);
  const current = uriToFilePath(context.uri);
  const currentFile = current && resolve(current);
  const fallback = getProjectIndex(context.sourceRoots, context.vfs, context.importMappings);
  let currentSeen = false;
  for (const filePath of files) {
    const isCurrent = currentFile === filePath;
    if (isCurrent) currentSeen = true;
    const session = isCurrent ? context.session : await getProjectSessionForFilePath(filePath, context, name, fallback);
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
  return async (path: string): Promise<ResolveContext> => {
    const uri = pathToUri(path);
    if (uri === context.uri) return context;
    const dir = dirname(path);
    let pending = projects.get(dir);
    if (!pending) {
      pending = loadProject(dir, context.vfs);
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

export async function resolveMemberReferencesAcrossFiles(
  context: ResolveContext,
  includeDeclaration: boolean
): Promise<Location[]> {
  const memberSymbol = await resolveCanonicalMemberSymbol(context);
  if (!memberSymbol) {
    return [];
  }

  const roots = effectiveSourceRoots(context.sourceRoots, memberSymbol.filePath);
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

  for await (const { filePath, session, ast } of referenceSessions(context, roots, memberSymbol.memberName)) {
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
      !member.computed && member.property instanceof Identifier && member.property.name === memberSymbol.memberName);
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
      const objectType = expressionTypes.get(member.object);
      if (!objectType || (!(objectType instanceof NamedType) && !(objectType instanceof ArrayType))) {
        continue;
      }
      const objectClassName = objectType instanceof ArrayType ? "Array" : objectType.name;
      const range = nodeRange(member.property);
      if (!range) {
        continue;
      }
      let matches = owners.get(objectClassName);
      if (matches === undefined) {
        const owner = await resolveCanonicalMemberSymbol({
          ...await projectFor(filePath), session, ...range.start
        }, member);
        matches = !!owner && resolve(owner.filePath) === resolve(memberSymbol.filePath)
          && rangesEqual(owner.range, memberSymbol.range);
        owners.set(objectClassName, matches);
      }
      if (matches) addLocation(pathToUri(filePath), range);
    }
  }

  return locations;
}

export async function resolveReferencesAcrossFiles(
  context: ResolveContext,
  includeDeclaration: boolean,
  rename = false
): Promise<Location[]> {
  const alias = aliasAtPosition(context);
  if (alias) {
    if (!alias.exported) return localReferencesFromContext(context, includeDeclaration);
    const local = nodeRange(alias.binding.localNode);
    if (!local) return [];
    context = { ...context, ...local.start };
  }
  const memberLocations = await resolveMemberReferencesAcrossFiles(context, includeDeclaration);
  if (memberLocations.length > 0) {
    return memberLocations;
  }

  const localFallbackReferences = localReferencesFromContext(context, includeDeclaration);
  const symbol = await resolveCanonicalSymbol(context);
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

  const roots = effectiveSourceRoots(context.sourceRoots, symbol.filePath);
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

  for await (const { filePath, session, ast } of referenceSessions(context, roots, symbol.name)) {
    const uri = pathToUri(filePath);

    if (resolve(filePath) === resolve(symbol.filePath)) {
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

    for (const binding of importBindings(ast.body)) {
      if (binding.kind !== "named" || binding.importedName !== symbol.name) continue;
      const importer = binding.from.startsWith(".") ? context : await projectFor(filePath);
      const target = await resolveImportTargetInContext(filePath, binding.from, importer);
      if (!target || resolve(target) !== resolve(symbol.filePath)) continue;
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

  if (!includeDeclaration) {
    return locations.filter((location) => !(
      location.uri === pathToUri(symbol.filePath) && rangesEqual(location.range, symbol.range)
    ));
  }

  return locations;
}
