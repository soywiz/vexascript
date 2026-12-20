import { createAnalysisSession, type AnalysisSession } from "compiler/lsp/analysisSession";
import type { Statement } from "compiler/ast/ast";
import type { AmbientModuleLocation } from "compiler/lsp/ambientTypesLoader";
import { collectTopLevelDeclarationsFromAst } from "compiler/analysis/projectIndex";
import type { SymbolExport } from "compiler/lsp/importFixes";
import { parseSource } from "compiler/pipeline/parse";
import type { WorkspaceEntry } from "./workspace";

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
      return createAnalysisSession(source, {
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
