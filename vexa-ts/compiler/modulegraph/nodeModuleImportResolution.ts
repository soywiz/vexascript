import { loadProject } from "../project/project";
import { loadAmbientTypesForProject } from "./ambientTypes";
import { inlineTypeImports } from "compiler/modulegraph/importedSymbols";
import { collectExtensionBindings, type ModuleExtensionBindings } from "../runtime/jsmodule/implicitExports";
import { ExportStatement, ImportSpecifier, ImportStatement, Program, type Statement } from "compiler/syntax/ast";
import type { ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import type { Vfs } from "compiler/vfs";
import { pathToFileURL } from "compiler/utils/path";
import { isNodeBuiltin } from "./nodeBuiltins";
import { resolveNodeModulesTypingsPath } from "./nodeTypes";

export interface ResolvedNodeModuleImports {
  extensionBindings?: ModuleExtensionBindings;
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
  const needsNodeAmbientTypes = importAst.body.some((statement) =>
    isNodeBuiltin((statement as ImportStatement).from.value)
  );
  const { collectAllImportedDeclarations } = await import("compiler/editor/importedDeclarations");
  const collect = async (loadNodeAmbientTypes: boolean) => {
    // Include the project's named ambient modules as well as globals.
    // Standard Node declarations are also a fallback for unresolved imports.
    const project = loadNodeAmbientTypes ? await loadProject(importerFilePath, vfs) : null;
    const types = project?.types ?? [];
    const nodeAmbientTypes = loadNodeAmbientTypes
      ? await loadAmbientTypesForProject(importerFilePath, types.includes("node") ? types : [...types, "node"], { vfs })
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
export async function resolveStandaloneImports(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  ambientGlobalDeclarations: readonly Statement[] = []
): Promise<ResolvedNodeModuleImports> {
  const imports = [...ast.body, ...inlineTypeImports(ast)].filter((statement): statement is ImportStatement =>
    statement instanceof ImportStatement
  );
  const resolved: ResolvedNodeModuleImports = imports.length
    ? await collectSourceImports(imports, importerFilePath, vfs, ambientGlobalDeclarations)
    : { externalDeclarations: [], externalDeclarationLocations: new Map(), importedSymbols: new Map() };
  if (!importerFilePath.endsWith(".vx")) return resolved;
  // Forwarded declarations supply runtime names without introducing local bindings.
  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement) || statement.typeOnly || !statement.from || !statement.specifiers) continue;
    if (!statement.from.value.startsWith(".")) continue;
    const names = statement.specifiers.filter(item => !item.typeOnly && (!item.local || item.local.name === item.exported.name))
      .map(item => new ImportSpecifier(item.exported));
    if (!names.length) continue;
    const source = await collectSourceImports([new ImportStatement(names, statement.from)], importerFilePath, vfs, ambientGlobalDeclarations);
    collectExtensionBindings(resolved.extensionBindings ??= new Map(), statement.from.value,
      new Set(names.map(item => item.imported.name)), source.externalDeclarations);
  }
  return resolved;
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
