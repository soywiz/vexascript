import { decoratorOptions } from "../runtime/jsemit/decorators";
import { ExportStatement, FunctionStatement, Identifier, ImportStatement, NodeKind, VarStatement } from "compiler/syntax/ast";
import type { Program, Statement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { parseSource, type ParseArtifacts, type ParsedSource } from "compiler/parse";
import { compileParsedSource, compileSource } from "compiler/compile";
import type { TopLevelTypes } from "compiler/analysis/Analysis";
import { ExternalDeclarationIndex } from "compiler/analysis/declarationIndex";
import { dynamicImportSymbolName, getImportedSymbolResolution, type ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import {
  builtinType,
  namedType,
  NamedType,
  objectTypeWithProperties,
  UNKNOWN_TYPE,
  type AnalysisType
} from "compiler/analysis/types";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import {
  createNodeModuleImportResolutionCache,
  resolveNodeModuleImportsForRuntime,
  type NodeModuleImportResolutionCache,
  type NodeModuleImportResolutionWorkCounters
} from "compiler/modulegraph/nodeModuleImportResolution";
import { vfs, type Vfs } from "compiler/vfs";
import { ensureEcmaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";
import { dirname, extname, relative, resolve } from "compiler/utils/path";
import { monotonicNow } from "compiler/utils/time";
import { collectExtensionBindings, collectImplicitVexaExportPlan, type ModuleExtensionBindings } from "../runtime/jsmodule/implicitExports";
import { stripBundledCommonJsImports, stripBundledModuleSyntax } from "../runtime/jsmodule/bundlingStripping";
import {
  createTranspileRuntimeSeed,
  transpile,
  type TranspileResult,
  type TranspileTarget
} from "../runtime/transpile";
import {
  createLocalModuleResolver,
  isBundledLocalModulePath,
  localDynamicImportSpecifiers,
  localImportSpecifiers,
  localReexportSpecifiers,
  parserOptionsForModulePath,
  type LocalDynamicImport,
  type LocalImportDependency
} from "./localModuleResolution";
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

const TYPE_DECLARATION_KINDS = new Set<Statement["kind"]>([
  NodeKind.ClassStatement,
  NodeKind.InterfaceStatement,
  NodeKind.EnumStatement,
  NodeKind.TypeAliasStatement
]);
const EMPTY_DECLARATIONS: Statement[] = [];

function importHasRuntimeBindings(statement: ImportStatement): boolean {
  if (statement.typeOnly === true) {
    return false;
  }
  if (statement.defaultImport || statement.namespaceImport || statement.sideEffectOnly === true) {
    return true;
  }
  return statement.specifiers.some((specifier) => specifier.typeOnly !== true);
}

interface ProjectReexport {
  statement: ExportStatement;
  targetPath: string;
}

interface ProjectExport {
  type: AnalysisType | undefined;
  typeAlias: AnalysisType | undefined;
  sourcePath: string;
  sourceName: string;
}

interface ProjectLocalExports {
  names: Map<string, string>;
  nominals: Map<string, Statement>;
  extensions: Map<string, Statement[]>;
}

const localExports = new WeakMap<Program, ProjectLocalExports>();

function projectLocalExports(program: Program): ProjectLocalExports {
  const cached = localExports.get(program);
  if (cached) return cached;

  const nominals = new Map<string, Statement>();
  const extensions = new Map<string, Statement[]>();

  const names = new Map<string, string>();
  const add = (name: string, localName: string): void => {
    if (!names.has(name)) names.set(name, localName);
  };
  for (const statement of program.body) {
    // A named export can refer to an unwrapped declaration elsewhere in
    // this module. Retain the original statement once for all importers.
    const candidate = unwrapExportedDeclaration(statement);
    if ((candidate instanceof FunctionStatement || candidate instanceof VarStatement) &&
        candidate.receiverType && candidate.name instanceof Identifier) {
      const name = candidate.name.name;
      const group = extensions.get(name) ?? [];
      group.push(candidate);
      extensions.set(name, group);
      add(name, name);
    }
    if (candidate?.kind === NodeKind.ClassStatement || candidate?.kind === NodeKind.EnumStatement ||
        candidate?.kind === NodeKind.InterfaceStatement) {
      const name = declarationName(statement);
      if (name && !nominals.has(name)) nominals.set(name, statement);
    }
    if (!(statement instanceof ExportStatement) || statement.from) continue;
    for (const specifier of statement.specifiers ?? []) {
      add(specifier.exported.name, (specifier.local ?? specifier.exported).name);
    }
    const declaration = statement.declaration;
    if (!declaration || statement.isDefault) continue;
    const name = declarationName(statement);
    if (typeof name === "string") add(name, name);
    if (declaration instanceof VarStatement) {
      for (const declarator of declaration.declarations ?? []) {
        for (const identifier of bindingIdentifiers(declarator.name)) {
          add(identifier.name, identifier.name);
        }
      }
    }
  }
  const index = { names, nominals, extensions };
  localExports.set(program, index);
  return index;
}

function projectExportType(
  filePath: string,
  name: string,
  analyses: ReadonlyMap<string, TopLevelTypes | null>,
  parsedModules: ReadonlyMap<string, ParseArtifacts | null>,
  reexports: ReadonlyMap<string, readonly ProjectReexport[]>,
  visited?: Set<string>
): ProjectExport | undefined {
  const analysis = analyses.get(filePath);
  const program = parsedModules.get(filePath)?.ast;
  const index = program && projectLocalExports(program);
  const localType = (localName: string): ProjectExport | undefined => {
    const type = analysis?.getTopLevelSymbolType(localName);
    const typeAlias = analysis?.getTopLevelTypeAlias(localName);
    return type || typeAlias || index?.extensions.has(localName)
      ? { type, typeAlias, sourcePath: filePath, sourceName: localName } : undefined;
  };
  const localName = index?.names.get(name);
  if (localName !== undefined) return localType(localName);

  const exports = reexports.get(filePath);
  if (!exports?.length) return localType(name);
  const active = visited ?? new Set<string>();
  const key = JSON.stringify([filePath, name]);
  if (active.has(key)) return undefined;
  active.add(key);
  try {
    for (const { statement, targetPath } of exports) {
      const specifier = statement.specifiers?.find((item) => item.exported.name === name);
      if (specifier) {
        return projectExportType(targetPath, (specifier.local ?? specifier.exported).name, analyses, parsedModules, reexports, active);
      }
    }
    let matched: ProjectExport | undefined;
    for (const { statement, targetPath } of exports) {
      if (!statement.exportAll || statement.namespaceExport || name === "default") continue;
      const exported = projectExportType(targetPath, name, analyses, parsedModules, reexports, active);
      if (!exported) continue;
      if (matched && (matched.sourcePath !== exported.sourcePath || matched.sourceName !== exported.sourceName)) {
        return undefined;
      }
      matched = exported;
    }
    return matched ?? localType(name);
  } finally {
    active.delete(key);
  }
}

function projectRuntimeExportNames(
  filePath: string,
  parsedModules: ReadonlyMap<string, ParseArtifacts | null>,
  reexports: ReadonlyMap<string, readonly ProjectReexport[]>,
  visited: Set<string> = new Set()
): Set<string> {
  if (visited.has(filePath)) return new Set();
  visited.add(filePath);
  const ast = parsedModules.get(filePath)?.ast;
  const names = new Set<string>();
  for (const statement of ast?.body ?? []) {
    if (!(statement instanceof ExportStatement) || statement.typeOnly) continue;
    if (statement.isDefault) names.add("default");
    if (statement.namespaceExport) names.add(statement.namespaceExport.name);
    for (const specifier of statement.specifiers ?? []) {
      if (!specifier.typeOnly) names.add(specifier.exported.name);
    }
    const declaration = statement.declaration;
    if (!declaration || statement.isDefault || declaration.kind === NodeKind.InterfaceStatement ||
      declaration.kind === NodeKind.TypeAliasStatement) continue;
    if (declaration instanceof VarStatement) {
      for (const name of bindingIdentifiers(declaration.name)) names.add(name.name);
      for (const item of declaration.declarations ?? []) {
        for (const name of bindingIdentifiers(item.name)) names.add(name.name);
      }
    } else {
      const name = declarationName(statement);
      if (name) names.add(name);
    }
  }
  for (const specifier of collectImplicitVexaExportPlan(ast ?? null, filePath).esmSpecifiers) {
    const separator = specifier.indexOf(" as ");
    names.add(separator >= 0 ? specifier.slice(separator + 4) : specifier);
  }
  for (const { statement, targetPath } of reexports.get(filePath) ?? []) {
    if (!statement.exportAll || statement.namespaceExport || statement.typeOnly) continue;
    for (const name of projectRuntimeExportNames(targetPath, parsedModules, reexports, visited)) {
      if (name !== "default") names.add(name);
    }
  }
  visited.delete(filePath);
  return names;
}

function addImportedProjectTypes(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  statement: ImportStatement,
  resolveExport: (name: string) => ProjectExport | undefined,
  programFor: (path: string) => Program | null | undefined
): void {
  for (const specifier of statement.specifiers) {
    const imported = resolveExport(specifier.imported.name);
    if (imported?.type || imported?.typeAlias) {
      const resolution = getImportedSymbolResolution(importedSymbols, (specifier.local ?? specifier.imported).name);
      if (imported.type) resolution.type = imported.type;
      if (imported.typeAlias) resolution.typeAlias = imported.typeAlias;
      // Preserve the exporting declaration before merging dependency scopes.
      // Two providers may export types with the same spelling.
      if ((specifier.local ?? specifier.imported).name !== imported.sourceName && imported.type instanceof NamedType) {
        const program = programFor(imported.sourcePath);
        const statement = program && projectLocalExports(program).nominals.get(imported.sourceName);
        if (statement) {
          resolution.declarationOrigin = { statement, filePath: imported.sourcePath, exportedName: imported.sourceName };
        }
      }
    }
  }
}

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

interface ExternalDeclarationLocation {
  filePath: string;
  line: number;
  character: number;
}

function moduleEmitRuntimeSeed(
  declarations: readonly Statement[],
  locations: ReadonlyMap<Statement, ExternalDeclarationLocation>,
  baseSeed?: EmitProgramRuntimeSeed
): EmitProgramRuntimeSeed {
  return createTranspileRuntimeSeed(declarations, baseSeed, (statement) => {
    const path = locations.get(statement)?.filePath;
    return !path || parserOptionsForModulePath(path).language !== "typescript";
  });
}

interface ModuleTypeContext {
  declarations: Statement[];
  locations: Map<Statement, ExternalDeclarationLocation>;
  localDeclarations: Statement[];
  localLocations: Map<Statement, ExternalDeclarationLocation>;
}

function appendModuleTypeContext(
  target: ModuleTypeContext,
  source: ModuleTypeContext
): void {
  appendExternalDeclarations(
    target.declarations,
    target.locations,
    source.declarations,
    source.locations
  );
  appendExternalDeclarations(
    target.localDeclarations,
    target.localLocations,
    source.localDeclarations,
    source.localLocations
  );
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

function sameStatementArray(left: readonly Statement[], right: readonly Statement[]): boolean {
  return left.length === right.length && left.every((statement, index) => statement === right[index]);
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

function isInlineAssetModulePath(filePath: string): boolean {
  const extension = extname(filePath).toLowerCase();
  return extension === ".json" || extension === ".txt" || extension === ".css";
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
  return targetPath && isInlineAssetModulePath(targetPath) ? targetPath : null;
}

function declarationName(statement: Statement): string | null {
  if (statement instanceof VarStatement) {
    const varStatement = statement as VarStatement;
    if (varStatement.receiverType) {
      return bindingIdentifiers(varStatement.name)[0]?.name ?? null;
    }
  }
  if (statement instanceof FunctionStatement) {
    const functionStatement = statement as FunctionStatement;
    if (functionStatement.receiverType && functionStatement.operator) {
      return functionStatement.name.name;
    }
  }
  const candidate = unwrapExportedDeclaration(statement);
  if (!candidate) {
    return null;
  }
  if (candidate instanceof VarStatement) {
    const varStatement = candidate as VarStatement;
    if (varStatement.receiverType) {
      return bindingIdentifiers(varStatement.name)[0]?.name ?? null;
    }
  }
  if (candidate instanceof FunctionStatement) {
    const functionStatement = candidate as FunctionStatement;
    if (functionStatement.receiverType && functionStatement.operator) {
      return functionStatement.name.name;
    }
  }
  const named = candidate as { name?: Identifier };
  if (named.name && named.name instanceof Identifier) {
    return (named.name as Identifier).name;
  }
  return null;
}

function jsonValueType(value: unknown): AnalysisType {
  if (typeof value === "string") {
    return builtinType("string");
  }
  if (typeof value === "number") {
    return builtinType("number");
  }
  if (typeof value === "boolean") {
    return builtinType("boolean");
  }
  if (value === null) {
    return builtinType("null");
  }
  if (Array.isArray(value)) {
    return namedType("Array", [value.length > 0 ? jsonValueType(value[0]) : UNKNOWN_TYPE]);
  }
  if (typeof value === "object") {
    const properties: Record<string, AnalysisType> = {};
    for (const [key, propertyValue] of Object.entries(value as Record<string, unknown>)) {
      properties[key] = jsonValueType(propertyValue);
    }
    return objectTypeWithProperties(properties);
  }
  return UNKNOWN_TYPE;
}

function assetImportBindingNames(statement: ImportStatement): string[] {
  const names: string[] = [];
  if (statement.defaultImport) {
    names.push(statement.defaultImport.name);
  }
  if (statement.namespaceImport) {
    names.push(statement.namespaceImport.name);
  }
  for (const specifier of statement.specifiers) {
    names.push((specifier.local ?? specifier.imported).name);
  }
  return names;
}

function emitAssetImportBindings(
  statement: ImportStatement,
  assetPath: string,
  source: string
): { code: string; importedType: AnalysisType } {
  const extension = extname(assetPath).toLowerCase();
  const explicitText = textModuleSourceSpecifier(statement.from.value) !== null;
  if (!explicitText && extension === ".css" && statement.sideEffectOnly === true) {
    return {
      code: [
        'if (typeof document !== "undefined") {',
        '  const style = document.createElement("style");',
        `  style.textContent = ${JSON.stringify(source)};`,
        "  document.head.appendChild(style);",
        "}"
      ].join("\n"),
      importedType: builtinType("string")
    };
  }
  const jsonModule = !explicitText && extension === ".json";
  const value = jsonModule ? JSON.parse(source) : source;
  const literal = JSON.stringify(value);
  const importedType = jsonModule ? jsonValueType(value) : builtinType("string");
  const lines: string[] = [];

  if (statement.defaultImport) {
    lines.push(`const ${statement.defaultImport.name} = ${literal};`);
  }
  if (statement.namespaceImport) {
    lines.push(`const ${statement.namespaceImport.name} = ${literal};`);
  }
  for (const specifier of statement.specifiers) {
    const localName = (specifier.local ?? specifier.imported).name;
    lines.push(`const ${localName} = ${literal}[${JSON.stringify(specifier.imported.name)}];`);
  }

  return { code: lines.join("\n"), importedType };
}

/**
 * Collects the top-level declarations of `dependencyAst` whose name matches one
 * of `importedNames`. Returned declarations are intended to be passed to
 * `transpile` as `externalDeclarations` for the importing module.
 */
function collectImportedDeclarations(dependencyAst: Program, importedNames: Set<string>): Statement[] {
  const result: Statement[] = [];
  for (const statement of dependencyAst.body) {
    const declaration = unwrapExportedDeclaration(statement) ?? statement;
    const isHelperTypeDeclaration = TYPE_DECLARATION_KINDS.has(declaration.kind);
    const name = declarationName(statement);
    if (!isHelperTypeDeclaration && (!name || !importedNames.has(name))) {
      continue;
    }
    if (declaration) {
      result.push(declaration);
    }
  }
  return result;
}

const declarationMembership = new WeakMap<readonly Statement[], Set<Statement>>();

function declarationSet(declarations: readonly Statement[]): Set<Statement> {
  let membership = declarationMembership.get(declarations);
  if (!membership) {
    membership = new Set(declarations);
    declarationMembership.set(declarations, membership);
  }
  return membership;
}

function appendExternalDeclarations(
  target: Statement[],
  targetLocations: Map<Statement, ExternalDeclarationLocation>,
  declarations: readonly Statement[],
  locations: ReadonlyMap<Statement, ExternalDeclarationLocation>,
  fallbackFilePath?: string
): void {
  if (declarations.length === 0) return;
  const seen = declarationSet(target);
  for (const declaration of declarations) {
    if (!seen.has(declaration)) {
      seen.add(declaration);
      target.push(declaration);
    }
    if (targetLocations.has(declaration)) continue;
    const location = locations.get(declaration) ?? (fallbackFilePath
      ? {
          filePath: fallbackFilePath,
          line: declaration.firstToken?.range.start.line ?? 0,
          character: declaration.firstToken?.range.start.column ?? 0
        }
      : undefined);
    if (location) {
      targetLocations.set(declaration, location);
    }
  }
}

function withLocalDeclarationPriority(
  externalDeclarations: readonly Statement[],
  localDeclarations: readonly Statement[]
): Statement[] {
  if (localDeclarations.length === 0 || sameStatementArray(externalDeclarations, localDeclarations)) {
    return [...externalDeclarations];
  }
  const localSet = declarationSet(localDeclarations);
  return [
    ...externalDeclarations.filter((declaration) => !localSet.has(declaration)),
    ...localDeclarations
  ];
}

/**
 * Loads the .d.ts typings for every bare-specifier import in `ast` and merges
 * their declarations into `externalDeclarations` and their imported-binding
 * resolutions into `importedSymbols`. This gives the CLI type-checker the same npm
 * package information the LSP already has. VexaScript also needs it without
 * diagnostics to lower constructors, extensions and implicit awaits.
 */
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
  externalDeclarations.push(...imported.externalDeclarations);
  declarationMembership.delete(externalDeclarations);
  for (const [declaration, location] of imported.externalDeclarationLocations) {
    externalDeclarationLocations.set(declaration, location);
  }
  for (const [name, resolution] of imported.importedSymbols) {
    importedSymbols.set(name, resolution);
  }
}

async function localAssetImportSpecifiers(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>
): Promise<{ statement: ImportStatement; targetPath: string }[]> {
  const imports: { statement: ImportStatement; targetPath: string }[] = [];
  for (const statement of ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const importStatement = statement as ImportStatement;
    const targetPath = await resolveInlineAssetModulePath(importerFilePath, importStatement.from.value, vfs, importMappings);
    if (targetPath) {
      imports.push({ statement: importStatement, targetPath });
    }
  }
  return imports;
}

function appendImplicitVexaCommonJsExports(code: string, ast: Program | null, filePath: string): string {
  const plan = collectImplicitVexaExportPlan(ast, filePath);
  if (plan.commonJsLines.length === 0) {
    return code;
  }
  return code.trim().length > 0 ? `${code}\n${plan.commonJsLines.join("\n")}` : plan.commonJsLines.join("\n");
}

function appendImplicitVexaExports(code: string, ast: Program | null, filePath: string): string {
  const plan = collectImplicitVexaExportPlan(ast, filePath);
  if (plan.esmSpecifiers.length === 0) {
    return code;
  }
  const exportClause = `export { ${plan.esmSpecifiers.join(", ")} };`;
  return code.trim().length > 0 ? `${code}\n${exportClause}` : exportClause;
}

async function collectGlobalSymbolFiles(paths: readonly string[], activeVfs: Vfs): Promise<string[]> {
  const result: string[] = [];
  const seen = new Set<string>();
  const visit = async (path: string): Promise<void> => {
    const normalized = resolve(path);
    if (seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    let stats;
    try {
      stats = await activeVfs.stat(normalized);
    } catch {
      return;
    }
    if (stats.isDirectory) {
      let entries;
      try {
        entries = await activeVfs.readDir(normalized);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) {
          continue;
        }
        await visit(resolve(normalized, entry.name));
      }
      return;
    }
    if (stats.isFile && isBundledLocalModulePath(normalized)) {
      result.push(normalized);
    }
  };
  for (const path of paths) {
    await visit(path);
  }
  return result.sort();
}

function collectGlobalSymbolDeclarations(programs: readonly (Program | null)[]): Statement[] {
  const declarations: Statement[] = [];
  for (const ast of programs) {
    if (ast) {
      declarations.push(...ast.body);
    }
  }
  return declarations;
}

export interface GlobalSymbolDeclarationFile {
  filePath: string;
  declarations: Statement[];
}

export async function loadGlobalSymbolDeclarationFiles(paths: readonly string[], activeVfs: Vfs = vfs()): Promise<GlobalSymbolDeclarationFile[]> {
  const files = await collectGlobalSymbolFiles(paths, activeVfs);
  const declarationFiles: GlobalSymbolDeclarationFile[] = [];
  for (const filePath of files) {
    const source = await activeVfs.readFile(filePath);
    if (source === null) {
      continue;
    }
    declarationFiles.push({
      filePath,
      declarations: parseSource(source, parserOptionsForModulePath(filePath)).ast?.body ?? []
    });
  }
  return declarationFiles;
}

export async function loadGlobalSymbolDeclarations(paths: readonly string[], activeVfs: Vfs = vfs()): Promise<Statement[]> {
  return (await loadGlobalSymbolDeclarationFiles(paths, activeVfs)).flatMap((file) => file.declarations);
}

function ambientDeclarationsForGlobalFile(
  file: Program | null,
  ambient: readonly Statement[],
  globals: readonly Statement[]
): Statement[] {
  const local = new Set(file?.body);
  return [...ambient, ...globals.filter((declaration) => !local.has(declaration))];
}

function globalThisAssignments(ast: Program | null, filePath: string): string {
  const plan = collectImplicitVexaExportPlan(ast, filePath);
  return plan.commonJsLines
    .map((line) => line.replace(/^exports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(.+);$/, "globalThis.$1 = $2;"))
    .filter((line) => line.startsWith("globalThis."))
    .join("\n");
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
  const localTypeContextByPath = new Map<string, ModuleTypeContext>();
  const pendingTypeContextConsumersByPath = new Map<string, ModuleTypeContext[]>();
  const sourceByPath = new Map<string, string>();
  const parsedByPath = new Map<string, ParseArtifacts | null>();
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
    const bundledSpecifiers = new Set<string>();
    if (ast) {
      const localImports = await localImportSpecifiers(ast, filePath, resolveModule, options.typeCheck !== false);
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
      for (const { statement, targetPath } of await localAssetImportSpecifiers(ast, filePath, activeVfs, importMappings)) {
        bundledSpecifiers.add(statement.from.value);
        const assetSource = await loadSource(targetPath);
        if (assetSource === null) {
          errors.push(`Unable to read asset module '${targetPath}'`);
          continue;
        }
        try {
          const { importedType } = emitAssetImportBindings(statement, targetPath, assetSource);
          for (const bindingName of assetImportBindingNames(statement)) {
            const existing = importedSymbols.get(bindingName) ?? {};
            existing.type = importedType;
            importedSymbols.set(bindingName, existing);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(`Unable to load asset module '${targetPath}': ${message}`);
        }
      }
      for (const { statement, targetPath } of localImports) {
        bundledSpecifiers.add(statement.from.value);
        if (options.typeCheck === false && !importHasRuntimeBindings(statement)) {
          continue;
        }
        if (!globalSourceFileSet.has(targetPath)) {
          await visit(targetPath);
        }
        const currentTypeContext: ModuleTypeContext = {
          declarations: externalDeclarations,
          locations: externalDeclarationLocations,
          localDeclarations: localExternalDeclarations,
          localLocations: localExternalDeclarationLocations
        };
        const dependencyLocalContext = localTypeContextByPath.get(targetPath);
        if (dependencyLocalContext) {
          appendModuleTypeContext(currentTypeContext, dependencyLocalContext);
        } else {
          const consumers = pendingTypeContextConsumersByPath.get(targetPath) ?? [];
          consumers.push(currentTypeContext);
          pendingTypeContextConsumersByPath.set(targetPath, consumers);
        }
        const dependencyAst = (await loadParsed(targetPath, parserOptionsForModulePath(targetPath)))?.ast ?? null;
        if (dependencyAst) {
          const importedNames = new Set(
            statement.specifiers.map((specifier) => specifier.imported.name)
          );
          const localDeclarations = collectImportedDeclarations(dependencyAst, importedNames);
          appendExternalDeclarations(
            externalDeclarations,
            externalDeclarationLocations,
            localDeclarations,
            new Map(),
            targetPath
          );
          appendExternalDeclarations(
            localExternalDeclarations,
            localExternalDeclarationLocations,
            localDeclarations,
            new Map(),
            targetPath
          );
        }
        const dependencyAnalysis = analysisByPath.get(targetPath);
        if (dependencyAnalysis) {
          addImportedProjectTypes(importedSymbols, statement, (name) => ({
            type: dependencyAnalysis.getTopLevelSymbolType(name),
            typeAlias: dependencyAnalysis.getTopLevelTypeAlias(name),
            sourceName: name,
            sourcePath: targetPath
          }), () => dependencyAst);
        }
      }
    }

    const completedTypeContext: ModuleTypeContext = {
      declarations: externalDeclarations,
      locations: externalDeclarationLocations,
      localDeclarations: localExternalDeclarations,
      localLocations: localExternalDeclarationLocations
    };
    localTypeContextByPath.set(filePath, completedTypeContext);
    for (const consumer of pendingTypeContextConsumersByPath.get(filePath) ?? []) {
      appendModuleTypeContext(consumer, completedTypeContext);
    }
    pendingTypeContextConsumersByPath.delete(filePath);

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
        externalDeclarationLocations
      ),
      ...decoratorOptions(options),
      ...(options.jsxFactory ? { jsxFactory: options.jsxFactory } : {}),
      ...(options.jsxFragmentFactory ? { jsxFragmentFactory: options.jsxFragmentFactory } : {}),
      ...(options.jsxImportSource ? { jsxImportSource: options.jsxImportSource } : {})
    });
    errors.push(...result.errors);
    diagnostics.push(...result.diagnostics);
    warnings.push(...result.warnings);

    const assetBindingChunks: string[] = [];
    if (ast) {
      for (const { statement, targetPath } of await localAssetImportSpecifiers(ast, filePath, activeVfs, importMappings)) {
        const assetSource = await loadSource(targetPath);
        if (assetSource === null) {
          continue;
        }
        try {
          const { code } = emitAssetImportBindings(statement, targetPath, assetSource);
          if (code) {
            assetBindingChunks.push(code);
          }
        } catch {
          // The earlier type-collection pass already recorded the load error.
        }
      }
    }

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
  const incrementalState = incrementalModuleGraphState(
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
  const localTypeContextByPath = new Map<string, ModuleTypeContext>();
  const pendingTypeContextConsumersByPath = new Map<string, ModuleTypeContext[]>();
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
      declarations: externalDeclarations,
      locations: externalDeclarationLocations,
      localDeclarations: localExternalDeclarations,
      localLocations: localExternalDeclarationLocations
    };
    const addDeclarations = (targetPath: string, declarations: readonly Statement[]): void => {
      appendExternalDeclarations(externalDeclarations, externalDeclarationLocations, declarations, new Map(), targetPath);
      appendExternalDeclarations(localExternalDeclarations, localExternalDeclarationLocations, declarations, new Map(), targetPath);
    };
    const addDependencyTypes = async (targetPath: string, importedNames: Set<string>): Promise<void> => {
      const dependencyLocalContext = localTypeContextByPath.get(targetPath);
      if (dependencyLocalContext) {
        appendModuleTypeContext(currentTypeContext, dependencyLocalContext);
      } else {
        const consumers = pendingTypeContextConsumersByPath.get(targetPath) ?? [];
        consumers.push(currentTypeContext);
        pendingTypeContextConsumersByPath.set(targetPath, consumers);
      }
      const dependencyAst = (await loadParsed(targetPath, parserOptionsForModulePath(targetPath)))?.ast;
      if (!dependencyAst) return;
      addDeclarations(targetPath, collectImportedDeclarations(dependencyAst, importedNames));
    };
    const bundledAssetSpecifiers = new Set<string>();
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
        if (extensions && !reusableTypeContext) addDeclarations(origin.sourcePath, extensions);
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
      for (const { statement, targetPath } of await localAssetImportSpecifiers(ast, filePath, activeVfs, importMappings)) {
        bundledAssetSpecifiers.add(statement.from.value);
        const assetSource = await loadSource(targetPath);
        if (assetSource === null) {
          errors.push(`Unable to read asset module '${targetPath}'`);
          continue;
        }
        try {
          const { importedType } = emitAssetImportBindings(statement, targetPath, assetSource);
          if (!reusableTypeContext) {
            for (const bindingName of assetImportBindingNames(statement)) {
              const existing = importedSymbols.get(bindingName) ?? {};
              existing.type = importedType;
              importedSymbols.set(bindingName, existing);
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(`Unable to load asset module '${targetPath}': ${message}`);
        }
      }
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
        await addDependencyTypes(targetPath, importedNames);
        addImportedProjectTypes(importedSymbols, statement, (name) =>
          projectExportType(targetPath, name, analysisByPath, parsedByPath, reexportsByPath),
          path => parsedByPath.get(path)?.ast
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
          if (!reusableTypeContext) await addDependencyTypes(targetPath, names);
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
          await addDependencyTypes(targetPath, names);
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

    const completedTypeContext: ModuleTypeContext = {
      declarations: externalDeclarations,
      locations: externalDeclarationLocations,
      localDeclarations: localExternalDeclarations,
      localLocations: localExternalDeclarationLocations
    };
    localTypeContextByPath.set(filePath, completedTypeContext);
    for (const consumer of pendingTypeContextConsumersByPath.get(filePath) ?? []) {
      appendModuleTypeContext(consumer, completedTypeContext);
    }
    pendingTypeContextConsumersByPath.delete(filePath);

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
        moduleAmbientEmitRuntimeSeed
      );
    }
    const result = transpile(source, {
      compilationArtifacts,
      sourceFilePath: filePath,
      target,
      emitSourceMap: false,
      emitCode: !checkOnly,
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

    const assetBindingChunks: string[] = [];
    if (ast) {
      for (const { statement, targetPath } of await localAssetImportSpecifiers(ast, filePath, activeVfs, importMappings)) {
        const assetSource = await loadSource(targetPath);
        if (assetSource === null) {
          continue;
        }
        try {
          const { code } = emitAssetImportBindings(statement, targetPath, assetSource);
          if (code) {
            assetBindingChunks.push(code);
          }
        } catch {
          // The earlier type-collection pass already recorded the load error.
        }
      }
    }

    const emittedCode = moduleFormat === "commonjs"
      ? stripBundledCommonJsImports(result.code, bundledAssetSpecifiers)
      : stripBundledModuleSyntax(result.code, bundledAssetSpecifiers, {
          preserveExports: true
        });
    const emittedWithImplicitExports = moduleFormat === "commonjs"
      ? appendImplicitVexaCommonJsExports(emittedCode, ast, filePath)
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
  if (!assumeGlobals) {
    for (const filePath of globalSourceFiles) {
      if (initializeGlobalModules && filePath !== entryFilePath) {
        const parsed = parsedByPath.get(filePath);
        const usesModules = parsed?.ast?.body.some((statement) =>
          statement instanceof ImportStatement ? importHasRuntimeBindings(statement)
            : statement instanceof ExportStatement && !!statement.from && !statement.typeOnly
        );
        if (usesModules) await visit(filePath);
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
      const result = transpile(source, {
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
      globalChunks.push([code, assignments].filter((chunk) => chunk.trim().length > 0).join("\n"));
    }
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
