import { ExportStatement, FunctionStatement, Identifier, ImportStatement, NodeKind, VarStatement } from "compiler/syntax/ast";
import type { Program, Statement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { directTopLevelDeclarationNames } from "./navigation";
import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { type ParseArtifacts } from "compiler/parse";
import type { TopLevelTypes } from "compiler/analysis/Analysis";
import { getImportedSymbolResolution, setImportedSymbolDeclarationOrigin, type ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import { NamedType, type AnalysisType } from "compiler/analysis/types";
import { collectImplicitVexaExportPlan } from "../runtime/jsmodule/implicitExports";
import { parserOptionsForModulePath, type LocalImportDependency } from "./localModuleResolution";
import type { ParserOptions } from "compiler/syntax/parser";

const TYPE_DECLARATION_KINDS = new Set<Statement["kind"]>([
  NodeKind.ClassStatement,
  NodeKind.InterfaceStatement,
  NodeKind.EnumStatement,
  NodeKind.TypeAliasStatement
]);
export interface ProjectReexport {
  statement: ExportStatement;
  targetPath: string;
}

interface ProjectExport {
  type: AnalysisType | undefined;
  typeAlias: AnalysisType | undefined;
  sourcePath: string;
  sourceName: string;
  declaration: Statement | undefined;
  classBases?: TopLevelTypes["classBases"];
}

interface ProjectLocalExports {
  privateNames: Set<string>;
  names: Map<string, string>;
  declarations: Map<string, Statement>;
  extensions: Map<string, Statement[]>;
}

const localExports = new WeakMap<Program, ProjectLocalExports>();

export function projectLocalExports(program: Program): ProjectLocalExports {
  const cached = localExports.get(program);
  if (cached) return cached;

  const declarations = new Map<string, Statement>();
  const extensions = new Map<string, Statement[]>();

  const names = new Map<string, string>();
  const privateNames = new Set<string>();
  const add = (name: string, localName: string): void => {
    if (!names.has(name)) names.set(name, localName);
  };
  for (const statement of program.body) {
    if (statement.filePrivate) {
      for (const name of directTopLevelDeclarationNames(statement)) privateNames.add(name);
    }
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
        candidate?.kind === NodeKind.InterfaceStatement || (candidate instanceof FunctionStatement && !candidate.receiverType)) {
      const name = declarationName(statement);
      if (name && !declarations.has(name)) declarations.set(name, statement);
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
  const index = { names, declarations, extensions, privateNames };
  localExports.set(program, index);
  return index;
}

export function projectExportType(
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
    // A back edge can reach a parsed function before its owner has been checked.
    const declaration = index?.declarations.get(localName);
    const candidate = declaration && unwrapExportedDeclaration(declaration);
    const signature = !analysis && candidate instanceof FunctionStatement && candidate.returnType;
    return type || typeAlias || index?.extensions.has(localName) || signature
      ? { type, typeAlias, sourcePath: filePath, sourceName: localName, declaration, classBases: analysis?.classBases } : undefined;
  };
  const localName = index?.names.get(name);
  if (localName !== undefined) return localType(localName);
  if (index?.privateNames.has(name)) return undefined;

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

export function projectRuntimeExportNames(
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

export function addImportedProjectTypes(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  statement: ImportStatement,
  resolveExport: (name: string) => ProjectExport | undefined
): void {
  for (const specifier of statement.specifiers) {
    const imported = resolveExport(specifier.imported.name);
    if (!imported) continue;
    const localName = (specifier.local ?? specifier.imported).name;
    if (!imported.type && !imported.typeAlias && !imported.declaration) continue;
    const resolution = getImportedSymbolResolution(importedSymbols, localName);
    if (imported.type) resolution.type = imported.type;
    if (imported.typeAlias) resolution.typeAlias = imported.typeAlias;
    // Overloads and inherited members belong to the source module even
    // when the consumer has declarations with the same spelling.
    const declaration = imported.declaration;
    if (!declaration) continue;
    const candidate = unwrapExportedDeclaration(declaration);
    if (!imported.type || localName !== imported.sourceName && imported.type instanceof NamedType ||
        candidate instanceof FunctionStatement || candidate?.kind === NodeKind.ClassStatement) {
      setImportedSymbolDeclarationOrigin(
        importedSymbols, localName, declaration, imported.sourcePath, imported.sourceName, imported.classBases
      );
    }
  }
}

export interface ExternalDeclarationLocation {
  filePath: string;
  line: number;
  character: number;
}

export interface ModuleTypeContext {
  filePath: string;
  pendingImports: readonly LocalImportDependency[] | undefined;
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
    target.filePath,
    target.declarations,
    target.locations,
    source.declarations,
    source.locations
  );
  appendExternalDeclarations(
    target.filePath,
    target.localDeclarations,
    target.localLocations,
    source.localDeclarations,
    source.localLocations
  );
}

export function addDeclarations(context: ModuleTypeContext, path: string, declarations: readonly Statement[]): void {
  const locations = new Map<Statement, ExternalDeclarationLocation>();
  appendExternalDeclarations(context.filePath, context.declarations, context.locations, declarations, locations, path);
  appendExternalDeclarations(context.filePath, context.localDeclarations, context.localLocations, declarations, locations, path);
}

// Both bundle modes publish a module's scope before following its imports.
// Back edges need declared types now and the completed scope for later importers.
export class ModuleTypeContexts {
  private readonly modules = new Map<string, ModuleTypeContext>();
  private readonly consumers = new Map<string, ModuleTypeContext[]>();

  constructor(private readonly loadParsed: (path: string, options: ParserOptions) => Promise<ParseArtifacts | null>) {}

  begin(path: string, context: ModuleTypeContext): void {
    this.modules.set(path, context);
  }

  async connect(target: ModuleTypeContext, path: string, names: Set<string>): Promise<void> {
    const source = this.modules.get(path);
    if (source) appendModuleTypeContext(target, source);
    if (!source || source.pendingImports) {
      const waiting = this.consumers.get(path) ?? [];
      waiting.push(target);
      this.consumers.set(path, waiting);
      // A function signature may use a type imported after the cyclic edge.
      // Read declarations only, without re-entering the graph traversal.
      for (const { targetPath } of source?.pendingImports ?? []) {
        const dependency = this.modules.get(targetPath);
        if (dependency === target || dependency === source) continue;
        const program = (await this.loadParsed(targetPath, parserOptionsForModulePath(targetPath)))?.ast;
        if (program) addDeclarations(target, targetPath, collectImportedDeclarations(program, new Set<string>()));
      }
    }
    const program = (await this.loadParsed(path, parserOptionsForModulePath(path)))?.ast;
    if (program) addDeclarations(target, path, collectImportedDeclarations(program, names));
  }

  finish(path: string, context: ModuleTypeContext): void {
    context.pendingImports = undefined;
    for (const consumer of this.consumers.get(path) ?? []) appendModuleTypeContext(consumer, context);
    this.consumers.delete(path);
  }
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

/**
 * Collects the top-level declarations of `dependencyAst` whose name matches one
 * of `importedNames`. Returned declarations are intended to be passed to
 * `transpile` as `externalDeclarations` for the importing module.
 */
export function collectImportedDeclarations(dependencyAst: Program, importedNames: Set<string>): Statement[] {
  const result: Statement[] = [];
  for (const statement of dependencyAst.body) {
    if (statement.filePrivate) continue;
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

export function sameStatementArray(left: readonly Statement[], right: readonly Statement[]): boolean {
  return left.length === right.length && left.every((statement, index) => statement === right[index]);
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

export function appendExternalDeclarations(
  ownerPath: string,
  target: Statement[],
  targetLocations: Map<Statement, ExternalDeclarationLocation>,
  declarations: readonly Statement[],
  locations: ReadonlyMap<Statement, ExternalDeclarationLocation>,
  fallbackFilePath?: string
): void {
  if (declarations.length === 0) return;
  const seen = declarationSet(target);
  for (const declaration of declarations) {
    // A cycle can bring a module's own declarations back through a dependency.
    // Keep them local so the checker resolves their aliases in the owning scope.
    const origin = locations.get(declaration);
    if ((origin?.filePath ?? fallbackFilePath) === ownerPath) continue;
    if (!seen.has(declaration)) {
      seen.add(declaration);
      target.push(declaration);
    }
    if (targetLocations.has(declaration)) continue;
    const location = origin ?? (fallbackFilePath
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

export function withLocalDeclarationPriority(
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
