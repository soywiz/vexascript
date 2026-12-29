import { inlineTypeImports } from "compiler/modulegraph/importedSymbols";
import { ImportStatement, Program, type Statement } from "compiler/syntax/ast";
import type { ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import type { Vfs } from "compiler/vfs";
import { pathToFileURL } from "compiler/utils/path";
import { isNodeBuiltin, resolveNodeModulesTypingsPath } from "compiler/modulegraph/moduleResolution";

export interface ResolvedNodeModuleImports {
  externalDeclarations: Statement[];
  externalDeclarationLocations: Map<Statement, {
    filePath: string;
    line: number;
    character: number;
  }>;
  importedSymbols: Map<string, ImportedSymbolResolution>;
}

export interface NodeModuleImportResolutionCache {
  entries: Map<string, Promise<ResolvedNodeModuleImports>>;
}

export interface NodeModuleImportResolutionWorkCounters {
  nodeModuleImportResolutionCount: number;
  nodeModuleImportCacheHitCount: number;
  selectiveTypingsBuilds: number;
  selectiveTypingsExactCacheHits: number;
  selectiveTypingsSupersetCacheHits: number;
  typingsFileIndexBuilds: number;
  typingsFileIndexCacheHits: number;
  typingsFileIndexEdgeResolutions: number;
}

export function createNodeModuleImportResolutionCache(): NodeModuleImportResolutionCache {
  return { entries: new Map() };
}

async function collectSourceImports(
  imports: ImportStatement[],
  importerFilePath: string,
  vfs: Vfs,
  ambientGlobalDeclarations: readonly Statement[] = [],
  workCounters?: NodeModuleImportResolutionWorkCounters
): Promise<ResolvedNodeModuleImports> {
  const importAst = new Program(imports);
  let needsNodeAmbientTypes = importAst.body.some((statement) =>
    isNodeBuiltin((statement as ImportStatement).from.value)
  );
  const { collectAllImportedDeclarations } = await import("compiler/editor/importedDeclarations");
  const collect = async (loadNodeAmbientTypes: boolean) => {
    const nodeAmbientTypes = loadNodeAmbientTypes
      ? await import("compiler/editor/ambientTypesLoader").then(({ loadAmbientTypesForProject }) =>
          loadAmbientTypesForProject(importerFilePath, ["node"], { vfs })
        )
      : {
          globalDeclarations: [] as Statement[],
          moduleDeclarations: new Map<string, Statement[]>()
        };
    return collectAllImportedDeclarations(importAst, {
      uri: pathToFileURL(importerFilePath).toString(),
      sourceRoots: [],
      vfs,
      ambientModuleDeclarations: nodeAmbientTypes.moduleDeclarations,
      ambientGlobalDeclarations: [
        ...ambientGlobalDeclarations,
        ...nodeAmbientTypes.globalDeclarations
      ],
      ...(workCounters ? { workCounters } : {})
    });
  };
  let imported = await collect(needsNodeAmbientTypes);
  if (!needsNodeAmbientTypes && imported.invalidImportedBindings.size > 0) {
    needsNodeAmbientTypes = true;
    imported = await collect(true);
  }
  return {
    externalDeclarations: imported.externalDeclarations,
    externalDeclarationLocations: imported.externalDeclarationLocations,
    importedSymbols: imported.importedSymbols
  };
}

async function nodeModuleImportResolutionKey(
  imports: ImportStatement[],
  importerFilePath: string,
  vfs: Vfs
): Promise<string> {
  const typingsPaths = await Promise.all(imports.map((statement) =>
    resolveNodeModulesTypingsPath(importerFilePath, statement.from.value, { vfs })
  ));
  return JSON.stringify(imports.map((statement, index) => [
    typingsPaths[index] ?? `${importerFilePath}\0${statement.from.value}`,
    statement.defaultImport?.name ?? "",
    statement.namespaceImport?.name ?? "",
    statement.typeOnly === true,
    statement.specifiers.map((specifier) => [
      specifier.imported.name,
      specifier.local?.name ?? "",
      specifier.typeOnly === true
    ])
  ]));
}

// A single-file build has no module graph to supply local declarations.
// Collect them alongside package imports so lowering sees the same receivers.
export function resolveStandaloneImports(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  ambientGlobalDeclarations: readonly Statement[] = []
): Promise<ResolvedNodeModuleImports> {
  const imports = [...ast.body, ...inlineTypeImports(ast)].filter((statement): statement is ImportStatement =>
    statement instanceof ImportStatement
  );
  if (imports.length === 0) {
    return Promise.resolve({ externalDeclarations: [], externalDeclarationLocations: new Map(), importedSymbols: new Map() });
  }
  return collectSourceImports(imports, importerFilePath, vfs, ambientGlobalDeclarations);
}

export async function resolveNodeModuleImportsForRuntime(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  ambientGlobalDeclarations: readonly Statement[] = [],
  cache?: NodeModuleImportResolutionCache,
  workCounters?: NodeModuleImportResolutionWorkCounters,
  localSourceImports?: ReadonlySet<ImportStatement>
): Promise<ResolvedNodeModuleImports> {
  // The graph resolves named imports from local source declarations and exports.
  const imports = [...ast.body, ...inlineTypeImports(ast)].filter((statement): statement is ImportStatement =>
    statement instanceof ImportStatement &&
    !statement.from.value.startsWith(".") &&
    !statement.from.value.startsWith("/") &&
    (!localSourceImports?.has(statement) || !!statement.defaultImport || !!statement.namespaceImport)
  );
  if (imports.length === 0) {
    return { externalDeclarations: [], externalDeclarationLocations: new Map(), importedSymbols: new Map() };
  }
  if (!cache) {
    if (workCounters) workCounters.nodeModuleImportResolutionCount += 1;
    return collectSourceImports(
      imports,
      importerFilePath,
      vfs,
      ambientGlobalDeclarations,
      workCounters
    );
  }
  const key = await nodeModuleImportResolutionKey(imports, importerFilePath, vfs);
  const cached = cache.entries.get(key);
  if (cached) {
    if (workCounters) workCounters.nodeModuleImportCacheHitCount += 1;
    return cached;
  }
  if (workCounters) workCounters.nodeModuleImportResolutionCount += 1;
  const pending = collectSourceImports(
    imports,
    importerFilePath,
    vfs,
    ambientGlobalDeclarations,
    workCounters
  );
  cache.entries.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    cache.entries.delete(key);
    throw error;
  }
}
