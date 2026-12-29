import {
  AnalysisSessionCache,
  createAnalysisSession,
  type AnalysisSession,
  type ExternalDeclarationsResolver,
} from "compiler/editor/analysisSession";
import { clearNodeModuleTypingsCache } from "compiler/editor/nodeModulesTypings";
import { playgroundDecoratorDirectives, type WorkspaceVfs } from "./workspaceVfs";
import { normalizeWorkspacePath } from "./workspacePaths";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Statement } from "compiler/syntax/ast";
import type { AmbientModuleLocation } from "compiler/editor/ambientTypesLoader";
import { collectTopLevelDeclarationsFromAst } from "compiler/analysis/projectIndex";
import type { SymbolExport } from "compiler/editor/importFixes";
import { parseSource } from "compiler/parse";
import type { WorkspaceEntry } from "./workspace";

export type VexaLanguageWorkerSnapshot = {
  uri: string;
  path: string;
  version: number;
  source: string;
  entries: WorkspaceEntry[];
  importMappings?: Record<string, string>;
  globalSymbols?: { paths: string[]; emit?: "globalThis" | "assume" };
};

export function isWorkspaceGlobal(path: string, snapshot: VexaLanguageWorkerSnapshot): boolean {
  return snapshot.globalSymbols?.paths.some(candidate => {
    const root = normalizeWorkspacePath(candidate);
    return path === root || path.startsWith(root + "/");
  }) ?? false;
}

function sameWorkspaceInputs(previous: VexaLanguageWorkerSnapshot, next: VexaLanguageWorkerSnapshot): boolean {
  if (
    previous.uri !== next.uri || previous.path !== next.path ||
    previous.entries.length !== next.entries.length ||
    JSON.stringify(previous.importMappings) !== JSON.stringify(next.importMappings) ||
    JSON.stringify(previous.globalSymbols) !== JSON.stringify(next.globalSymbols)
  ) return false;

  // The active buffer normally supplies only the document text. If it also
  // declares workspace globals, edits can change the external declarations.
  if (previous.source !== next.source) {
    if (isWorkspaceGlobal(next.path, next)) return false;
    // The analysis cache normally retains project options across body edits.
    if (playgroundDecoratorDirectives(previous.source).experimentalDecorators !==
        playgroundDecoratorDirectives(next.source).experimentalDecorators) return false;
  }

  return next.entries.every((entry, index) => {
    const old = previous.entries[index];
    if (!old || entry.kind !== old.kind || entry.path !== old.path || entry.uri !== old.uri) return false;
    return entry.kind === "folder" || entry.uri === next.uri ||
      (old.kind === "file" && old.content === entry.content);
  });
}

// Keep one active document. Each request supplies its own resolver over its
// immutable workspace snapshot, including while an older request is pending.
export function createWorkspaceAnalysisResolver() {
  let previous: VexaLanguageWorkerSnapshot | undefined;
  let cache = new AnalysisSessionCache();
  let revision = 0;
  return (snapshot: VexaLanguageWorkerSnapshot, resolve: ExternalDeclarationsResolver) => {
    if (previous && !sameWorkspaceInputs(previous, snapshot)) {
      cache = new AnalysisSessionCache();
      clearNodeModuleTypingsCache();
    }
    previous = snapshot;
    // Monaco restarts model versions when an editor closes and reopens.
    const document = TextDocument.create(snapshot.uri, "vexa", ++revision, snapshot.source);
    return cache.getForDocumentAsync(document, resolve);
  };
}

// Export discovery only needs syntax. Keep plain symbols from the last snapshot,
// never the analysis sessions or their workspace-specific ambient declarations.
export function createWorkspaceSymbolIndex() {
  type FileSymbols = { source: string; importPath: string | undefined; symbols: SymbolExport[] };
  let previous = new Map<string, FileSymbols>();

  return (
    entries: readonly WorkspaceEntry[],
    importMappings: Readonly<Record<string, string>>,
    active?: { uri: string; source: string },
  ): SymbolExport[] => {
    const aliases = new Map(Object.entries(importMappings).map(([name, path]) => [path, name]));
    const current = new Map<string, FileSymbols>();
    const result: SymbolExport[] = [];
    for (const entry of entries) {
      if (entry.kind !== "file" || entry.language !== "vexa") continue;
      const source = entry.uri === active?.uri ? active.source : entry.content;
      const importPath = aliases.get(entry.path);
      let file = previous.get(entry.path);
      if (!file || file.source !== source || file.importPath !== importPath) {
        const declarations = collectTopLevelDeclarationsFromAst(parseSource(source).ast);
        const symbols = declarations.map(({ name, kind, receiverType, memberKind }) => ({
          name, kind, filePath: entry.path,
          ...(importPath ? { importPath } : {}),
          ...(receiverType ? { receiverType } : {}),
          ...(memberKind ? { memberKind } : {}),
        }));
        file = { source, importPath, symbols };
      }
      current.set(entry.path, file);
      for (const symbol of file.symbols) result.push(symbol);
    }
    previous = current;
    return result;
  };
}

interface CachedWorkspaceSessionEntry {
  source: string;
  workspaceRevision: number;
  session: Promise<AnalysisSession | null>;
}

export interface CachedWorkspaceSessionResolverOptions {
  workspaceVfs?: WorkspaceVfs;
  getAmbientDeclarations(): Promise<Statement[]>;
  getGlobalDeclarations?(): Promise<WorkspaceGlobalDeclarations>;
  getWorkspaceFileSource(uri: string): string | null;
  getWorkspaceRevision(): number;
  isRuntimeDeclarationPath?(filePath: string): boolean;
  pathToUri(filePath: string): string;
}

export interface WorkspaceGlobalDeclarations {
  declarations: Statement[];
  locations: ReadonlyMap<Statement, AmbientModuleLocation>;
}

export function createCachedWorkspaceSessionResolver(
  options: CachedWorkspaceSessionResolverOptions
): (filePath: string) => Promise<AnalysisSession | null> {
  const cache = new Map<string, CachedWorkspaceSessionEntry>();

  return async (filePath: string): Promise<AnalysisSession | null> => {
    const uri = options.pathToUri(filePath);
    const source = options.getWorkspaceFileSource(uri);
    if (source === null) {
      return null;
    }

    const workspaceRevision = options.getWorkspaceRevision();
    const cached = cache.get(filePath);
    if (
      cached &&
      cached.source === source &&
      cached.workspaceRevision === workspaceRevision
    ) {
      return cached.session;
    }

    const session = (async () => {
      if (options.isRuntimeDeclarationPath?.(filePath)) {
        return createAnalysisSession(source);
      }

      const globalDeclarations = await options.getGlobalDeclarations?.() ?? {
        declarations: [],
        locations: new Map()
      };
      const decorators = await options.workspaceVfs?.decoratorOptions(filePath, source);
      return createAnalysisSession(source, {
        ...decorators,
        ambientDeclarations: [
          ...globalDeclarations.declarations,
          ...await options.getAmbientDeclarations()
        ],
        ambientDeclarationLocations: globalDeclarations.locations
      });
    })();

    cache.set(filePath, {
      source,
      workspaceRevision,
      session,
    });

    session.catch(() => {
      const current = cache.get(filePath);
      if (current?.session === session) {
        cache.delete(filePath);
      }
    });

    return session;
  };
}
