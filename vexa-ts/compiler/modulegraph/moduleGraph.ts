import type { SourceMapSection } from "../runtime/jsemit/sourcemap";
import type { FunctionStatement } from "compiler/syntax/ast";
import {
  collectGlobalSymbolFiles,
  collectGlobalSymbolDeclarations,
  ambientDeclarationsForGlobalFile,
  globalThisAssignments
} from "./globalSymbols";
import {
  type ProjectReexport,
  projectLocalExports,
  projectExportType,
  projectRuntimeExportNames,
  addImportedProjectTypes,
  type ExternalDeclarationLocation,
  type ModuleTypeContext,
  addDeclarations,
  ModuleTypeContexts,
  collectImportedDeclarations,
  appendExternalDeclarations,
  sameStatementArray,
  withLocalDeclarationPriority
} from "./sourceTypes";
import { bindAssetImports, isAsset } from "./assetTypes";
import { assetBindings } from "../runtime/jsemit/bundle";
import { decoratorOptions } from "../runtime/jsemit/decorators";
import { ExportStatement, ImportStatement } from "compiler/syntax/ast";
import type { Program, Statement } from "compiler/syntax/ast";

import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { parseSource, type ParseArtifacts, type ParsedSource } from "compiler/parse";
import { compileParsedSource, compileSource } from "compiler/compile";
import type { TopLevelTypes } from "compiler/analysis/Analysis";
import { ExternalDeclarationIndex } from "compiler/analysis/declarationIndex";
import { dynamicImportSymbolName, type ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import { builtinType, objectTypeWithProperties, type AnalysisType } from "compiler/analysis/types";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import {
  createNodeModuleImportResolutionCache,
  resolveNodeModuleImportsForRuntime,
  type NodeModuleImportResolutionCache,
  type NodeModuleImportResolutionWorkCounters
} from "compiler/modulegraph/nodeModuleImportResolution";
import { vfs, type Vfs } from "compiler/vfs";
import { ensureEcmaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";
import { dirname, extname, relative } from "compiler/utils/path";
import { monotonicNow } from "compiler/utils/time";
import { collectExtensionBindings, collectImplicitVexaExportPlan, hasRuntimeImports, importHasRuntimeBindings, type ModuleExtensionBindings } from "../runtime/jsmodule/implicitExports";
import { stripBundledCommonJsImports, stripBundledModuleSyntax } from "../runtime/jsmodule/bundlingStripping";
import {
  createTranspileRuntimeSeed,
  transpile,
  type TranspileResult,
  type TranspileTarget
} from "../runtime/transpile";
import { createLocalModuleResolver, localDynamicImportSpecifiers, localImportSpecifiers, localReexportSpecifiers, parserOptionsForModulePath, type LocalDynamicImport, type LocalImportDependency } from "./localModuleResolution";
import {
  resolveTextModuleImportPath,
  textModuleSourceSpecifier
} from "../runtime/textModuleImports";
import type { EmitProgramRuntimeSeed } from "../runtime/jsemit/emitter";
import type { ModuleGraphIncrementalCache, ModuleGraphOptions } from "./moduleGraphModel";
export type {
  GlobalSymbolSourceOptions,
  ModuleGraphIncrementalCache,
  ModuleGraphOptions
} from "./moduleGraphModel";

/**
 * Resolves a project's local module graph and bundles it into a single
 * executable JavaScript module.
 *
 * VexaScript local files (`./foo`, `../bar`) do not produce real ES module exports,
 * so cross-file references cannot be resolved at runtime through the normal
 * module loader. For `run`, the entry file and every local `.vx` or `.ts` module it
 * imports (transitively) are transpiled and concatenated in dependency order
 * into one module, with the now-internal local `import` statements removed.
 *
 * Each module is transpiled with the declarations imported from its local
 * dependencies provided as `externalDeclarations`, so the analyzer and emitter
 * resolve cross-file classes, operator overloads and extension properties.
 */

const EMPTY_DECLARATIONS: Statement[] = [];

interface CachedModuleTypeContext {
  importKey: string;
  externalDeclarations: Statement[];
  externalDeclarationLocations: Map<Statement, ExternalDeclarationLocation>;
  importedSymbols: Map<string, ImportedSymbolResolution>;
  localExternalDeclarations: Statement[];
  localExternalDeclarationLocations: Map<Statement, ExternalDeclarationLocation>;
  emitRuntimeSeed: EmitProgramRuntimeSeed;
}

interface CachedCompiledModule {
  source: string;
  topLevelTypes: TopLevelTypes | null;
  emittedCode: string;
  errors: string[];
  warnings: string[];
  diagnostics: TranspileResult["diagnostics"];
}

function moduleEmitRuntimeSeed(
  declarations: readonly Statement[],
  locations: ReadonlyMap<Statement, ExternalDeclarationLocation>,
  importedSymbols: ReadonlyMap<string, ImportedSymbolResolution>,
  baseSeed?: EmitProgramRuntimeSeed
): EmitProgramRuntimeSeed {
  const seed = createTranspileRuntimeSeed(declarations, baseSeed, (statement) => {
    const path = locations.get(statement)?.filePath;
    return !path || parserOptionsForModulePath(path).language !== "typescript";
  });
  // Resolve aliases against the original buckets before replacing any local
  // names. An unaliased import may share its spelling with another source.
  const groups = new Map<string, FunctionStatement[]>();
  for (const [name, resolution] of importedSymbols) {
    const origin = resolution.declarationOrigin;
    if (!origin) continue;
    const functions = seed.overloadBuckets.get(origin.exportedName);
    if (functions) groups.set(name, functions.filter(fn => locations.get(fn)?.filePath === origin.filePath));
  }
  for (const [name, functions] of groups) seed.overloadBuckets.set(name, functions);
  return seed;
}

interface ModuleGraphIncrementalState {
  configurationKey: string;
  ambientDeclarations: readonly Statement[];
  typeContextByPath: Map<string, CachedModuleTypeContext>;
  compiledByPath: Map<string, CachedCompiledModule>;
}

const incrementalModuleGraphStates = new WeakMap<ModuleGraphIncrementalCache, ModuleGraphIncrementalState>();

export function createModuleGraphIncrementalCache(): ModuleGraphIncrementalCache {
  return {};
}

function moduleTypeContextImportKey(ast: Program, dynamicImports: readonly LocalDynamicImport[]): string {
  const imports = ast.body.filter((statement): statement is ImportStatement => statement instanceof ImportStatement);
  const reexports = ast.body.filter((statement): statement is ExportStatement =>
    statement instanceof ExportStatement && statement.from !== undefined
  );
  return JSON.stringify([
    imports.map((statement) => [
      statement.from.value,
      statement.defaultImport?.name ?? "",
      statement.namespaceImport?.name ?? "",
      statement.typeOnly === true,
      statement.sideEffectOnly === true,
      statement.specifiers.map((specifier) => [
        specifier.imported.name,
        specifier.local?.name ?? "",
        specifier.typeOnly === true
      ])
    ]),
    reexports.map((statement) => [
      statement.from?.value,
      statement.exportAll,
      statement.namespaceExport?.name,
      statement.typeOnly,
      statement.specifiers?.map((specifier) => [specifier.exported.name, specifier.local?.name, specifier.typeOnly])
    ]),
    dynamicImports
  ]);
}

function incrementalModuleGraphState(
  entryFilePath: string,
  target: TranspileTarget,
  moduleFormat: "esm" | "commonjs",
  importMappings: Readonly<Record<string, string>>,
  baseUrl: string | undefined,
  ambientDeclarations: readonly Statement[],
  options: ModuleGraphOptions
): ModuleGraphIncrementalState | undefined {
  const cache = options.incrementalCache;
  if (!cache) {
    return undefined;
  }

  const configurationKey = JSON.stringify([
    target, moduleFormat, options.typeCheck ?? true,
    options.jsxFactory, options.jsxFragmentFactory, options.jsxImportSource,
    decoratorOptions(options),
    baseUrl ?? "",
    Object.entries(importMappings).sort(([left], [right]) => left.localeCompare(right)),
    options.globalSymbols ?? null
  ]);
  let state = incrementalModuleGraphStates.get(cache);
  if (
    !state ||
    state.configurationKey !== configurationKey ||
    !sameStatementArray(state.ambientDeclarations, ambientDeclarations)
  ) {
    state = {
      configurationKey,
      ambientDeclarations,
      typeContextByPath: new Map(),
      compiledByPath: new Map()
    };
    incrementalModuleGraphStates.set(cache, state);
  } else if ((options.changedFiles ?? []).some((filePath) => filePath !== entryFilePath)) {
    state.typeContextByPath.clear();
    state.compiledByPath.clear();
  }
  return state;
}

async function resolveInlineAssetModulePath(
  importerFilePath: string,
  importPath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>
): Promise<string | null> {
  if (textModuleSourceSpecifier(importPath) !== null) {
    return resolveTextModuleImportPath(importerFilePath, importPath, vfs, importMappings);
  }
  if (!importPath.startsWith(".")) {
    return null;
  }
  const targetPath = await resolveImportTargetFilePath(importerFilePath, importPath, { vfs, importMappings });
  return targetPath && isAsset(importPath, targetPath) ? targetPath : null;
}

async function collectNodeModulesTypings(
  ast: Program,
  importerFilePath: string,
  localImports: readonly LocalImportDependency[],
  externalDeclarations: Statement[],
  externalDeclarationLocations: Map<Statement, ExternalDeclarationLocation>,
  importedSymbols: Map<string, ImportedSymbolResolution>,
  vfs: Vfs,
  ambientDeclarations: readonly Statement[] = [],
  cache?: NodeModuleImportResolutionCache,
  workCounters?: NodeModuleImportResolutionWorkCounters
): Promise<void> {
  const imported = await resolveNodeModuleImportsForRuntime(
    ast,
    importerFilePath,
    vfs,
    ambientDeclarations,
    cache,
    workCounters,
    new Set(localImports.map(({ statement }) => statement))
  );
  appendExternalDeclarations(
    importerFilePath, externalDeclarations, externalDeclarationLocations,
    imported.externalDeclarations, imported.externalDeclarationLocations
  );
  for (const [name, resolution] of imported.importedSymbols) {
    importedSymbols.set(name, resolution);
  }
}

async function collectAssetBindings(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  loadSource: (path: string) => Promise<string | null>,
  bundledSpecifiers: Set<string>,
  importedSymbols: Map<string, ImportedSymbolResolution> | undefined,
  errors: string[]
): Promise<string[]> {
  const chunks: string[] = [];
  for (const statement of ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const targetPath = await resolveInlineAssetModulePath(importerFilePath, statement.from.value, vfs, importMappings);
    if (!targetPath) continue;
    bundledSpecifiers.add(statement.from.value);
    const source = await loadSource(targetPath);
    if (source === null) {
      errors.push("Unable to read asset module '" + targetPath + "'");
      continue;
    }
    try {
      const { code, importedType } = assetBindings(statement, targetPath, source);
      if (code) chunks.push(code);
      if (importedSymbols) bindAssetImports(statement, importedType, importedSymbols);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push("Unable to load asset module '" + targetPath + "': " + message);
    }
  }
  return chunks;
}

function lineCount(chunks: readonly string[]): number {
  let count = 0;
  for (const chunk of chunks) if (chunk.trim()) count += chunk.split("\n").length;
  return count;
}

function appendImplicitVexaCommonJsExports(code: string, ast: Program | null, filePath: string, section?: SourceMapSection): string {
  const hoisted = ast && hasRuntimeImports(ast) ? new Set<string>() : undefined;
  const plan = collectImplicitVexaExportPlan(ast, filePath, hoisted);
  if (section) section.offset += hoisted?.size ?? 0;
  return [...(hoisted ?? []), code, ...plan.commonJsLines].filter(Boolean).join("\n");
}

function appendImplicitVexaExports(code: string, ast: Program | null, filePath: string): string {
  const plan = collectImplicitVexaExportPlan(ast, filePath);
  if (plan.esmSpecifiers.length === 0) {
    return code;
  }
  const exportClause = `export { ${plan.esmSpecifiers.join(", ")} };`;
  return code.trim().length > 0 ? `${code}\n${exportClause}` : exportClause;
}

export async function bundleModuleGraph(
  entryFilePath: string,
  target: TranspileTarget,
  options: ModuleGraphOptions = {}
): Promise<TranspileResult> {
  const activeVfs = options.vfs ?? vfs();
  const ambientDeclarations = options.ambientDeclarations ?? EMPTY_DECLARATIONS;
  const importMappings = options.importMappings ?? {};
  const resolveModule = createLocalModuleResolver(activeVfs, importMappings, options.baseUrl);
  await ensureEcmaScriptRuntimeProgram();

  const emittedByPath = new Map<string, string>();
  const analysisByPath = new Map<string, TopLevelTypes | null>();
  const externalDeclarationIndex = new ExternalDeclarationIndex();
  const sourceByPath = new Map<string, string>();
  const parsedByPath = new Map<string, ParseArtifacts | null>();
  const reexportsByPath = new Map<string, readonly ProjectReexport[]>();
  const order: string[] = [];
  const inProgress = new Set<string>();
  const errors: string[] = [];
  const warnings: string[] = [];
  const diagnostics: TranspileResult["diagnostics"] = [];
  const globalSourceFiles = (await collectGlobalSymbolFiles(options.globalSymbols?.paths ?? [], activeVfs))
    .filter((filePath) => filePath !== entryFilePath);
  const globalSourceFileSet = new Set(globalSourceFiles);

  const loadSource = async (filePath: string): Promise<string | null> => {
    if (sourceByPath.has(filePath)) {
      return sourceByPath.get(filePath) ?? null;
    }
    const source = await activeVfs.readFile(filePath);
    if (source !== null) {
      sourceByPath.set(filePath, source);
    }
    return source;
  };

  const loadParsed = async (filePath: string, parserOptions: ParserOptions): Promise<ParseArtifacts | null> => {
    if (parsedByPath.has(filePath)) {
      return parsedByPath.get(filePath) ?? null;
    }
    const source = await loadSource(filePath);
    if (source === null) {
      return null;
    }
    const parsed = parseSource(source, parserOptions);
    parsedByPath.set(filePath, parsed);
    return parsed;
  };
  const contexts = new ModuleTypeContexts(loadParsed);
  const globalParsed = await Promise.all(globalSourceFiles.map((filePath) => loadParsed(filePath, parserOptionsForModulePath(filePath))));
  const globalDeclarations = collectGlobalSymbolDeclarations(globalParsed.map((parsed) => parsed?.ast ?? null));
  const sharedAmbientDeclarations = globalDeclarations.length === 0
    ? ambientDeclarations
    : [...ambientDeclarations, ...globalDeclarations];

  const visit = async (filePath: string): Promise<void> => {
    if (emittedByPath.has(filePath) || inProgress.has(filePath)) {
      return;
    }
    inProgress.add(filePath);

    const source = await loadSource(filePath);
    if (source === null) {
      errors.push(`Unable to read module '${filePath}'`);
      inProgress.delete(filePath);
      return;
    }
    const parserOptions = parserOptionsForModulePath(filePath);
    const parsed = await loadParsed(filePath, parserOptions);
    const ast = parsed?.ast ?? null;

    const externalDeclarations: Statement[] = [];
    const externalDeclarationLocations = new Map<Statement, ExternalDeclarationLocation>();
    const localExternalDeclarations: Statement[] = [];
    const localExternalDeclarationLocations = new Map<Statement, ExternalDeclarationLocation>();
    const moduleAmbientDeclarations = sharedAmbientDeclarations;
    const importedSymbols = new Map<string, ImportedSymbolResolution>();
    const localImports = ast ? await localImportSpecifiers(ast, filePath, resolveModule, options.typeCheck !== false) : [];
    const currentTypeContext: ModuleTypeContext = {
      filePath,
      pendingImports: localImports,
      declarations: externalDeclarations,
      locations: externalDeclarationLocations,
      localDeclarations: localExternalDeclarations,
      localLocations: localExternalDeclarationLocations
    };
    contexts.begin(filePath, currentTypeContext);
    const bundledSpecifiers = new Set<string>();
    let assetBindingChunks: string[] = [];
    if (ast) {
      if (options.typeCheck !== false || parserOptions.language !== "typescript") {
        await collectNodeModulesTypings(
          ast,
          filePath,
          localImports,
          externalDeclarations,
          externalDeclarationLocations,
          importedSymbols,
          activeVfs,
          moduleAmbientDeclarations
        );
      }
      assetBindingChunks = await collectAssetBindings(ast, filePath, activeVfs, importMappings, loadSource,
        bundledSpecifiers, importedSymbols, errors);
      for (const { statement, targetPath } of localImports) {
        bundledSpecifiers.add(statement.from.value);
        if (options.typeCheck === false && !importHasRuntimeBindings(statement)) {
          continue;
        }
        if (!globalSourceFileSet.has(targetPath)) {
          await visit(targetPath);
        }
        const names = new Set(statement.specifiers.map(specifier => specifier.imported.name));
        await contexts.connect(currentTypeContext, targetPath, names);
        addImportedProjectTypes(importedSymbols, statement, (name) =>
          projectExportType(targetPath, name, analysisByPath, parsedByPath, reexportsByPath)
        );
      }
    }

    contexts.finish(filePath, currentTypeContext);

    const prioritizedExternalDeclarations = withLocalDeclarationPriority(
      externalDeclarations,
      localExternalDeclarations
    );

    // Store this module's analysis (resolved with its own cross-file types) so
    // modules that import from it can read their imported value types.
    const analysisOptions = {
      externalDeclarations: prioritizedExternalDeclarations,
      externalDeclarationLocations,
      externalDeclarationIndex,
      ambientDeclarations: moduleAmbientDeclarations,
      experimentalDecorators: options.experimentalDecorators === true,
      importedSymbols
    };
    const compilationArtifacts = parsed
      ? compileParsedSource(parsed, analysisOptions)
      : compileSource(source, parserOptions, analysisOptions);
    analysisByPath.set(filePath, compilationArtifacts.analysis?.getTopLevelTypes() ?? null);

    const result = transpile(source, {
      compilationArtifacts,
      sourceFilePath: filePath,
      target,
      emitSourceMap: false,
      parserOptions,
      externalDeclarations: prioritizedExternalDeclarations,
      importedSymbols,
      ambientDeclarations: moduleAmbientDeclarations,
      typeCheck: options.typeCheck ?? true,
      emitRuntimeSeed: moduleEmitRuntimeSeed(
        [...moduleAmbientDeclarations, ...prioritizedExternalDeclarations],
        externalDeclarationLocations,
        importedSymbols
      ),
      ...decoratorOptions(options),
      ...(options.jsxFactory ? { jsxFactory: options.jsxFactory } : {}),
      ...(options.jsxFragmentFactory ? { jsxFragmentFactory: options.jsxFragmentFactory } : {}),
      ...(options.jsxImportSource ? { jsxImportSource: options.jsxImportSource } : {})
    });
    errors.push(...result.errors);
    diagnostics.push(...result.diagnostics);
    warnings.push(...result.warnings);

    const emittedCode = stripBundledModuleSyntax(result.code, bundledSpecifiers, {
      preserveExports: filePath === entryFilePath
    });
    emittedByPath.set(
      filePath,
      [...assetBindingChunks, emittedCode].filter((chunk) => chunk.trim().length > 0).join("\n")
    );

    inProgress.delete(filePath);
    order.push(filePath);
  };

  await visit(entryFilePath);

  const globalChunks: string[] = [];
  if ((options.globalSymbols?.emit ?? "globalThis") === "globalThis") {
    for (const filePath of globalSourceFiles) {
      const source = await loadSource(filePath);
      const parsed = await loadParsed(filePath, parserOptionsForModulePath(filePath));
      if (source === null || !parsed) {
        continue;
      }
      const globals = ambientDeclarationsForGlobalFile(parsed.ast, ambientDeclarations, globalDeclarations);
      const result = transpile(source, {
        compilationArtifacts: compileParsedSource(parsed, {
          experimentalDecorators: options.experimentalDecorators === true,
          ambientDeclarations: globals
        }),
        sourceFilePath: filePath,
        target,
        emitSourceMap: false,
        parserOptions: parserOptionsForModulePath(filePath),
        ambientDeclarations: globals,
        typeCheck: options.typeCheck ?? true,
        ...decoratorOptions(options),
        ...(options.jsxFactory ? { jsxFactory: options.jsxFactory } : {}),
        ...(options.jsxFragmentFactory ? { jsxFragmentFactory: options.jsxFragmentFactory } : {}),
        ...(options.jsxImportSource ? { jsxImportSource: options.jsxImportSource } : {})
      });
      errors.push(...result.errors);
      diagnostics.push(...result.diagnostics);
      warnings.push(...result.warnings);
      const code = stripBundledModuleSyntax(result.code, new Set(), { preserveExports: false });
      const assignments = globalThisAssignments(parsed.ast, filePath);
      globalChunks.push([code, assignments].filter((chunk) => chunk.trim().length > 0).join("\n"));
    }
  }

  const code = [
    ...globalChunks,
    ...order
    .map((filePath) => emittedByPath.get(filePath) ?? "")
  ].filter((chunk) => chunk.trim().length > 0).join("\n");

  return { code, warnings, errors, diagnostics };
}

export interface ModuleGraphSourcesResult {
  entrySource: string;
  moduleSources: Map<string, string>;
  parsedTypeScriptSources: ReadonlyMap<string, ParsedSource>;
  warnings: string[];
  errors: string[];
  diagnostics: TranspileResult["diagnostics"];
  watchedFiles: string[];
}

interface ModuleImportPaths {
  localImports: LocalImportDependency[];
  dynamicImports: LocalDynamicImport[];
}

function runtimeImportPaths({ localImports, dynamicImports }: ModuleImportPaths): string[] {
  return [
    ...localImports.filter(({ statement }) => importHasRuntimeBindings(statement)).map(({ targetPath }) => targetPath),
    ...dynamicImports.filter(({ targetPath }) => extname(targetPath).toLowerCase() === ".vx").map(({ targetPath }) => targetPath)
  ];
}

export async function bundleModuleGraphAsModules(
  entryFilePath: string,
  target: TranspileTarget,
  options: ModuleGraphOptions & {
    moduleFormat?: "esm" | "commonjs";
    sourceMaps?: Map<string, SourceMapSection[]>;
  } = {}
): Promise<ModuleGraphSourcesResult> {
  const phaseTimings = { parse: 0, analysis: 0, emit: 0 };
  const workCounts = {
    analyzedModuleCount: 0,
    emittedModuleCount: 0,
    reusedModuleCount: 0,
    ambientDeclarationVisitCount: 0,
    nodeModuleImportResolutionCount: 0,
    nodeModuleImportCacheHitCount: 0,
    selectiveTypingsBuilds: 0,
    selectiveTypingsExactCacheHits: 0,
    selectiveTypingsSupersetCacheHits: 0,
    typingsFileIndexBuilds: 0,
    typingsFileIndexCacheHits: 0,
    typingsFileIndexEdgeResolutions: 0
  };
  const activeVfs = options.vfs ?? vfs();
  const ambientDeclarations = options.ambientDeclarations ?? EMPTY_DECLARATIONS;
  const importMappings = options.importMappings ?? {};
  const resolveModule = createLocalModuleResolver(activeVfs, importMappings, options.baseUrl);
  const moduleFormat = options.moduleFormat ?? "esm";
  const sourceMaps = options.sourceMaps;
  const incrementalState = sourceMaps ? undefined : incrementalModuleGraphState(
    entryFilePath,
    target,
    moduleFormat,
    importMappings,
    options.baseUrl,
    ambientDeclarations,
    options
  );
  await ensureEcmaScriptRuntimeProgram();

  const emittedByPath = new Map<string, string>();
  const moduleImportsByPath = new Map<string, ModuleImportPaths>();
  const parsedTypeScriptSources = new Map<string, ParsedSource>();
  const runtimeDependenciesByPath = new Map<string, string[]>();
  const runtimeRoots = new Set<string>([entryFilePath]);
  const analysisByPath = new Map<string, TopLevelTypes | null>();
  const externalDeclarationIndex = new ExternalDeclarationIndex();
  const reexportsByPath = new Map<string, readonly ProjectReexport[]>();
  const sourceByPath = new Map<string, string>();
  const parsedByPath = new Map<string, ParseArtifacts | null>();
  const inProgress = new Set<string>();
  const watchedFiles = new Set<string>([entryFilePath]);
  const errors: string[] = [];
  const warnings: string[] = [];
  const diagnostics: TranspileResult["diagnostics"] = [];
  const globalSourceFiles = (await collectGlobalSymbolFiles(options.globalSymbols?.paths ?? [], activeVfs))
    .filter((filePath) => filePath !== entryFilePath);
  const globalSourceFileSet = new Set(globalSourceFiles);
  const assumeGlobals = options.globalSymbols?.emit === "assume";
  const initializeGlobalModules = globalSourceFiles.length > 0 && moduleFormat === "commonjs" && !assumeGlobals;
  const nodeModuleImportResolutionCache = createNodeModuleImportResolutionCache();

  const loadSource = async (filePath: string): Promise<string | null> => {
    if (sourceByPath.has(filePath)) {
      return sourceByPath.get(filePath) ?? null;
    }
    const source = await activeVfs.readFile(filePath);
    if (source !== null) {
      sourceByPath.set(filePath, source);
      watchedFiles.add(filePath);
    }
    return source;
  };

  const loadParsed = async (filePath: string, parserOptions: ParserOptions): Promise<ParseArtifacts | null> => {
    if (parsedByPath.has(filePath)) {
      return parsedByPath.get(filePath) ?? null;
    }
    const source = await loadSource(filePath);
    if (source === null) {
      return null;
    }
    const parseStartedAt = monotonicNow();
    const parsed = parseSource(source, parserOptions);
    phaseTimings.parse += monotonicNow() - parseStartedAt;
    parsedByPath.set(filePath, parsed);
    return parsed;
  };
  const contexts = new ModuleTypeContexts(loadParsed);
  const globalParsed = await Promise.all(globalSourceFiles.map((filePath) => loadParsed(filePath, parserOptionsForModulePath(filePath))));
  const globalDeclarations = collectGlobalSymbolDeclarations(globalParsed.map((parsed) => parsed?.ast ?? null));
  const sharedAmbientDeclarations = globalDeclarations.length === 0
    ? ambientDeclarations
    : [...ambientDeclarations, ...globalDeclarations];
  const ambientEmitRuntimeSeed = createTranspileRuntimeSeed(sharedAmbientDeclarations);

  const loadModuleImports = async (filePath: string, ast: Program | null): Promise<ModuleImportPaths> => {
    const cached = moduleImportsByPath.get(filePath);
    if (cached) return cached;
    if (!ast) return { localImports: [], dynamicImports: [] };
    const [localImports, dynamicImports] = await Promise.all([
      localImportSpecifiers(ast, filePath, resolveModule, options.typeCheck !== false),
      localDynamicImportSpecifiers(ast, filePath, resolveModule)
    ]);
    const imports: ModuleImportPaths = { localImports, dynamicImports };
    moduleImportsByPath.set(filePath, imports);
    return imports;
  };

  const findRuntimeModules = async (): Promise<Set<string>> => {
    const paths = new Set<string>();
    const pending = [entryFilePath];
    while (pending.length > 0) {
      const filePath = pending.pop()!;
      if (paths.has(filePath)) continue;
      paths.add(filePath);
      const parsed = await loadParsed(filePath, parserOptionsForModulePath(filePath));
      const imports = await loadModuleImports(filePath, parsed?.ast ?? null);
      pending.push(...runtimeImportPaths(imports));
    }
    return paths;
  };
  // The CommonJS bundler emits dynamic TypeScript dependencies from source.
  // Check those modules here and avoid emitting JavaScript that it discards.
  const runtimeModules = moduleFormat === "commonjs" && !initializeGlobalModules && !incrementalState
    ? await findRuntimeModules()
    : undefined;

  const visit = async (filePath: string): Promise<void> => {
    if (emittedByPath.has(filePath) || inProgress.has(filePath)) {
      return;
    }
    inProgress.add(filePath);

    const source = await loadSource(filePath);
    if (source === null) {
      errors.push(`Unable to read module '${filePath}'`);
      inProgress.delete(filePath);
      return;
    }
    const parserOptions = parserOptionsForModulePath(filePath);
    const parsed = await loadParsed(filePath, parserOptions);
    const ast = parsed?.ast ?? null;

    const imports = await loadModuleImports(filePath, ast);
    const { localImports, dynamicImports } = imports;
    const importKey = incrementalState && ast ? moduleTypeContextImportKey(ast, dynamicImports) : "";
    const cachedTypeContext = ast
      ? incrementalState?.typeContextByPath.get(filePath)
      : undefined;
    const reusableTypeContext = cachedTypeContext?.importKey === importKey
      ? cachedTypeContext
      : undefined;
    const externalDeclarations: Statement[] = reusableTypeContext?.externalDeclarations ?? [];
    const externalDeclarationLocations = reusableTypeContext?.externalDeclarationLocations
      ?? new Map<Statement, ExternalDeclarationLocation>();
    const localExternalDeclarations = reusableTypeContext?.localExternalDeclarations ?? [];
    const localExternalDeclarationLocations = reusableTypeContext?.localExternalDeclarationLocations
      ?? new Map<Statement, ExternalDeclarationLocation>();

    if (!runtimeModules) runtimeDependenciesByPath.set(filePath, runtimeImportPaths(imports));
    const explicitlyImportedGlobals = new Set<Statement>();
    for (const { statement, targetPath } of localImports) {
      if (!globalSourceFileSet.has(targetPath) || !importHasRuntimeBindings(statement)) continue;
      const target = parsedByPath.get(targetPath)?.ast;
      if (!target) continue;
      const names = new Set(statement.specifiers
        .filter((specifier) => !specifier.typeOnly && (!specifier.local || specifier.local.name === specifier.imported.name))
        .map((specifier) => specifier.imported.name));
      if (names.size === 0) continue;
      for (const declaration of collectImportedDeclarations(target, names)) {
        explicitlyImportedGlobals.add(declaration);
      }
    }
    const ambientCandidates = globalSourceFileSet.has(filePath)
      ? ambientDeclarationsForGlobalFile(ast, ambientDeclarations, globalDeclarations)
      : sharedAmbientDeclarations;
    const moduleAmbientDeclarations = explicitlyImportedGlobals.size === 0
      ? ambientCandidates
      : ambientCandidates.filter((declaration) =>
        !explicitlyImportedGlobals.has(unwrapExportedDeclaration(declaration) ?? declaration));
    const importedSymbols = reusableTypeContext
      ? new Map(reusableTypeContext.importedSymbols)
      : new Map<string, { type?: AnalysisType; displayType?: string }>();

    const moduleAmbientEmitRuntimeSeed = moduleAmbientDeclarations === sharedAmbientDeclarations
      ? ambientEmitRuntimeSeed
      : createTranspileRuntimeSeed(moduleAmbientDeclarations);
    let emitRuntimeSeed = reusableTypeContext?.emitRuntimeSeed;
    const currentTypeContext: ModuleTypeContext = {
      filePath,
      pendingImports: localImports,
      declarations: externalDeclarations,
      locations: externalDeclarationLocations,
      localDeclarations: localExternalDeclarations,
      localLocations: localExternalDeclarationLocations
    };
    contexts.begin(filePath, currentTypeContext);
    const bundledAssetSpecifiers = new Set<string>();
    let assetBindingChunks: string[] = [];
    const extensionBindings: ModuleExtensionBindings = new Map();
    const collectForwardedBindings = (from: string, targetPath: string, names: Set<string>) => {
      if (!targetPath.endsWith(".vx") || !names.size) return;
      const source = parsedByPath.get(targetPath)?.ast;
      if (source) collectExtensionBindings(extensionBindings, from, names, source.body);
      if (!reexportsByPath.has(targetPath)) return;
      for (const name of names) {
        const origin = projectExportType(targetPath, name, analysisByPath, parsedByPath, reexportsByPath);
        if (!origin || origin.sourcePath === targetPath || origin.sourceName !== name) continue;
        const owner = parsedByPath.get(origin.sourcePath)?.ast;
        if (!owner) continue;
        const extensions = projectLocalExports(owner).extensions.get(name);
        collectExtensionBindings(extensionBindings, from, new Set([name]), extensions ?? owner.body);
        if (extensions && !reusableTypeContext) addDeclarations(currentTypeContext, origin.sourcePath, extensions);
      }
    };
    if (ast) {
      if (!reusableTypeContext && (options.typeCheck !== false || parserOptions.language !== "typescript")) {
        await collectNodeModulesTypings(
          ast,
          filePath,
          localImports,
          externalDeclarations,
          externalDeclarationLocations,
          importedSymbols,
          activeVfs,
          moduleAmbientDeclarations,
          nodeModuleImportResolutionCache,
          workCounts
        );
      }
      assetBindingChunks = await collectAssetBindings(ast, filePath, activeVfs, importMappings, loadSource,
        bundledAssetSpecifiers, reusableTypeContext ? undefined : importedSymbols, errors);
      for (const { statement, targetPath } of localImports) {
        if (options.typeCheck === false && !importHasRuntimeBindings(statement)) {
          continue;
        }
        if (!globalSourceFileSet.has(targetPath) || ((initializeGlobalModules || assumeGlobals) && importHasRuntimeBindings(statement))) {
          await visit(targetPath);
        }
        const forwarded = reexportsByPath.has(targetPath) && targetPath.endsWith(".vx");
        if (reusableTypeContext && !forwarded) continue;
        const importedNames = new Set(statement.specifiers.map(spec => spec.imported.name));
        if (forwarded) collectForwardedBindings(statement.from.value, targetPath, importedNames);
        if (reusableTypeContext) continue;
        await contexts.connect(currentTypeContext, targetPath, importedNames);
        addImportedProjectTypes(importedSymbols, statement, (name) =>
          projectExportType(targetPath, name, analysisByPath, parsedByPath, reexportsByPath)
        );
      }
      if (options.typeCheck !== false || extname(filePath).toLowerCase() === ".vx") {
        const reexports = await localReexportSpecifiers(ast, filePath, resolveModule);
        if (reexports.length > 0) reexportsByPath.set(filePath, reexports);
        for (const { statement, targetPath } of reexports) {
          if (options.typeCheck === false && (statement.typeOnly || extname(targetPath).toLowerCase() !== ".vx")) continue;
          if (!globalSourceFileSet.has(targetPath) || ((initializeGlobalModules || assumeGlobals) && !statement.typeOnly)) {
            await visit(targetPath);
          }
          const names = new Set(statement.specifiers?.map((specifier) => (specifier.local ?? specifier.exported).name));
          if (statement.from && !statement.typeOnly) collectForwardedBindings(statement.from.value, targetPath, names);
          if (!reusableTypeContext) await contexts.connect(currentTypeContext, targetPath, names);
        }
      }
      for (const { specifier, targetPath } of dynamicImports) {
        if ((!globalSourceFileSet.has(targetPath) || initializeGlobalModules || assumeGlobals)
          && (options.typeCheck !== false || extname(targetPath).toLowerCase() === ".vx")) {
          // In transpile-only mode the JavaScript bundler handles dynamic TypeScript targets.
          await visit(targetPath);
        }
        if (options.typeCheck !== false && !reusableTypeContext && analysisByPath.get(targetPath)) {
          const names = projectRuntimeExportNames(targetPath, parsedByPath, reexportsByPath);
          await contexts.connect(currentTypeContext, targetPath, names);
          const properties = new Map<string, AnalysisType>();
          for (const name of names) {
            const type = projectExportType(targetPath, name, analysisByPath, parsedByPath, reexportsByPath)?.type;
            properties.set(name, type ?? builtinType("any"));
          }
          importedSymbols.set(dynamicImportSymbolName(specifier), { type: objectTypeWithProperties(properties) });
        }
      }
      if (!reusableTypeContext && incrementalState) {
        const updatedRuntimeSeed = moduleEmitRuntimeSeed(
          withLocalDeclarationPriority(externalDeclarations, localExternalDeclarations),
          externalDeclarationLocations,
          importedSymbols,
          moduleAmbientEmitRuntimeSeed
        );
        emitRuntimeSeed = updatedRuntimeSeed;
        const typeContext: CachedModuleTypeContext = {
          importKey,
          externalDeclarations,
          externalDeclarationLocations,
          importedSymbols: new Map<string, ImportedSymbolResolution>(importedSymbols),
          localExternalDeclarations,
          localExternalDeclarationLocations,
          emitRuntimeSeed: updatedRuntimeSeed
        };
        incrementalState.typeContextByPath.set(filePath, typeContext);
      }
    }

    contexts.finish(filePath, currentTypeContext);

    const prioritizedExternalDeclarations = withLocalDeclarationPriority(
      externalDeclarations,
      localExternalDeclarations
    );
    const relevantAmbientDeclarations = moduleAmbientDeclarations;
    workCounts.ambientDeclarationVisitCount += relevantAmbientDeclarations.length;

    const cachedCompiledModule = reusableTypeContext
      ? incrementalState?.compiledByPath.get(filePath)
      : undefined;
    if (cachedCompiledModule?.source === source) {
      workCounts.reusedModuleCount += 1;
      analysisByPath.set(filePath, cachedCompiledModule.topLevelTypes);
      emittedByPath.set(filePath, cachedCompiledModule.emittedCode);
      errors.push(...cachedCompiledModule.errors);
      warnings.push(...cachedCompiledModule.warnings);
      diagnostics.push(...cachedCompiledModule.diagnostics);
      inProgress.delete(filePath);
      return;
    }

    const checkOnly = runtimeModules !== undefined && parserOptions.language === "typescript" && !runtimeModules.has(filePath);
    const analysisStartedAt = monotonicNow();
    workCounts.analyzedModuleCount += 1;
    const analysisOptions = {
      externalDeclarations: prioritizedExternalDeclarations,
      externalDeclarationLocations,
      externalDeclarationIndex,
      experimentalDecorators: options.experimentalDecorators === true,
      checkTypes: options.typeCheck ?? true,
      diagnosticsOnly: checkOnly,
      ambientDeclarations: relevantAmbientDeclarations,
      importedSymbols
    };
    const compilationArtifacts = parsed
      ? compileParsedSource(parsed, analysisOptions)
      : compileSource(source, parserOptions, analysisOptions);
    phaseTimings.analysis += monotonicNow() - analysisStartedAt;
    const topLevelTypes = compilationArtifacts.analysis?.getTopLevelTypes() ?? null;
    analysisByPath.set(filePath, topLevelTypes);

    const emitStartedAt = monotonicNow();
    if (!checkOnly) {
      workCounts.emittedModuleCount += 1;
      emitRuntimeSeed ??= moduleEmitRuntimeSeed(
        prioritizedExternalDeclarations,
        externalDeclarationLocations,
        importedSymbols,
        moduleAmbientEmitRuntimeSeed
      );
    }
    const sourceLines: number[] | undefined = sourceMaps && extname(filePath).toLowerCase() === ".vx" ? [] : undefined;
    const result = transpile(source, {
      compilationArtifacts,
      sourceFilePath: filePath,
      target,
      emitSourceMap: false,
      emitCode: !checkOnly,
      ...(sourceLines ? { sourceLines } : {}),
      extensionBindings,
      moduleFormat,
      parserOptions,
      externalDeclarations: prioritizedExternalDeclarations,
      importedSymbols,
      ambientDeclarations: relevantAmbientDeclarations,
      typeCheck: options.typeCheck ?? true,
      ...(emitRuntimeSeed ? { emitRuntimeSeed } : {}),
      ...decoratorOptions(options),
      ...(options.jsxFactory ? { jsxFactory: options.jsxFactory } : {}),
      ...(options.jsxFragmentFactory ? { jsxFragmentFactory: options.jsxFragmentFactory } : {}),
      ...(options.jsxImportSource ? { jsxImportSource: options.jsxImportSource } : {})
    });
    phaseTimings.emit += monotonicNow() - emitStartedAt;
    errors.push(...result.errors);
    diagnostics.push(...result.diagnostics);
    warnings.push(...result.warnings);

    if (checkOnly) {
      if (parsed) parsedTypeScriptSources.set(filePath, { source, artifacts: parsed });
      emittedByPath.set(filePath, "");
      inProgress.delete(filePath);
      return;
    }

    const emittedCode = moduleFormat === "commonjs"
      ? stripBundledCommonJsImports(result.code, bundledAssetSpecifiers, sourceLines)
      : stripBundledModuleSyntax(result.code, bundledAssetSpecifiers, {
          preserveExports: true
        });
    const section = sourceLines?.length ? { path: filePath, source, lines: sourceLines, offset: lineCount(assetBindingChunks) } : undefined;
    if (section) sourceMaps?.set(filePath, [section]);
    const emittedWithImplicitExports = moduleFormat === "commonjs"
      ? appendImplicitVexaCommonJsExports(emittedCode, ast, filePath, section)
      : appendImplicitVexaExports(emittedCode, ast, filePath);
    const globalAssignment = initializeGlobalModules && globalSourceFileSet.has(filePath) && filePath !== entryFilePath
      ? "Object.assign(globalThis, exports);"
      : "";
    const emittedModuleCode = [...assetBindingChunks, emittedWithImplicitExports, globalAssignment]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n");
    emittedByPath.set(filePath, emittedModuleCode);
    incrementalState?.compiledByPath.set(filePath, {
      source,
      topLevelTypes,
      emittedCode: emittedModuleCode,
      errors: [...result.errors],
      warnings: [...result.warnings],
      diagnostics: [...result.diagnostics]
    });

    inProgress.delete(filePath);
  };

  await visit(entryFilePath);

  const globalChunks: string[] = [];
  const globalSections: SourceMapSection[] = [];
  if (!assumeGlobals) {
    for (const filePath of globalSourceFiles) {
      if (initializeGlobalModules && filePath !== entryFilePath) {
        const parsed = parsedByPath.get(filePath);
        if (parsed?.ast && hasRuntimeImports(parsed.ast)) await visit(filePath);
        if (emittedByPath.has(filePath)) {
          runtimeRoots.add(filePath);
          const importPath = relative(dirname(entryFilePath), filePath);
          const specifier = importPath.startsWith(".") ? importPath : "./" + importPath;
          globalChunks.push(`await import(${JSON.stringify(specifier)});`);
          continue;
        }
      }
      const source = await loadSource(filePath);
      const parsed = await loadParsed(filePath, parserOptionsForModulePath(filePath));
      if (source === null || !parsed) {
        continue;
      }
      const analysisStartedAt = monotonicNow();
      workCounts.analyzedModuleCount += 1;
      const globals = ambientDeclarationsForGlobalFile(parsed.ast, ambientDeclarations, globalDeclarations);
      const compilationArtifacts = compileParsedSource(parsed, { ambientDeclarations: globals, experimentalDecorators: options.experimentalDecorators === true });
      phaseTimings.analysis += monotonicNow() - analysisStartedAt;
      const emitStartedAt = monotonicNow();
      workCounts.emittedModuleCount += 1;
      const sourceLines: number[] | undefined = sourceMaps && extname(filePath).toLowerCase() === ".vx" ? [] : undefined;
      const result = transpile(source, {
        ...(sourceLines ? { sourceLines } : {}),
        compilationArtifacts,
        sourceFilePath: filePath,
        target,
        emitSourceMap: false,
        moduleFormat,
        parserOptions: parserOptionsForModulePath(filePath),
        ambientDeclarations: globals,
        typeCheck: options.typeCheck ?? true,
        ...decoratorOptions(options),
        ...(options.jsxFactory ? { jsxFactory: options.jsxFactory } : {}),
        ...(options.jsxFragmentFactory ? { jsxFragmentFactory: options.jsxFragmentFactory } : {}),
        ...(options.jsxImportSource ? { jsxImportSource: options.jsxImportSource } : {})
      });
      phaseTimings.emit += monotonicNow() - emitStartedAt;
      errors.push(...result.errors);
      diagnostics.push(...result.diagnostics);
      warnings.push(...result.warnings);
      const code = moduleFormat === "commonjs"
        ? stripBundledCommonJsImports(result.code, new Set())
        : stripBundledModuleSyntax(result.code, new Set(), { preserveExports: false });
      const assignments = globalThisAssignments(parsed.ast, filePath);
      if (sourceLines?.length) globalSections.push({ path: filePath, source, lines: sourceLines, offset: lineCount(globalChunks) });
      globalChunks.push([code, assignments].filter((chunk) => chunk.trim().length > 0).join("\n"));
    }
  }
  if (sourceMaps && globalChunks.length) {
    const entrySections = sourceMaps.get(entryFilePath) ?? [];
    for (const section of entrySections) section.offset += lineCount(globalChunks);
    sourceMaps.set(entryFilePath, [...globalSections, ...entrySections]);
  }

  const moduleCount = parsedByPath.size;
  options.profile?.({ phase: "parse", elapsedMs: phaseTimings.parse, moduleCount, ...workCounts });
  options.profile?.({ phase: "analysis", elapsedMs: phaseTimings.analysis, moduleCount, ...workCounts });
  options.profile?.({ phase: "emit", elapsedMs: phaseTimings.emit, moduleCount, ...workCounts });

  if (moduleFormat === "commonjs") {
    // The JavaScript bundler emits TypeScript modules reachable only through
    // dynamic imports. Semantic analysis leaves that bundler's input intact.
    const reachable = runtimeModules ?? new Set<string>();
    if (!runtimeModules) {
      const pending = [...runtimeRoots];
      while (pending.length > 0) {
        const filePath = pending.pop()!;
        if (reachable.has(filePath)) continue;
        reachable.add(filePath);
        pending.push(...(runtimeDependenciesByPath.get(filePath) ?? []));
      }
    }
    for (const filePath of emittedByPath.keys()) {
      if (parserOptionsForModulePath(filePath).language === "typescript" && !reachable.has(filePath)) {
        emittedByPath.delete(filePath);
      }
    }
  }
  return {
    entrySource: [...globalChunks, emittedByPath.get(entryFilePath) ?? ""].filter((chunk) => chunk.trim().length > 0).join("\n"),
    moduleSources: emittedByPath,
    parsedTypeScriptSources,
    warnings,
    errors,
    diagnostics,
    watchedFiles: [...watchedFiles]
  };
}
import type { ParserOptions } from "compiler/syntax/parser";
