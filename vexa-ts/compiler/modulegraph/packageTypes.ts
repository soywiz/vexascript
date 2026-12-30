import { BlockStatement, ClassStatement, ExportSpecifier, ExportStatement, ExprStatement, FunctionStatement, Identifier, ImportStatement, InterfaceStatement, NamespaceStatement, Program, Statement, TypeAliasStatement, VarStatement } from "compiler/syntax/ast";

import { clearNodeModulesTypingsPathCache, resolveNodeModulesTypingsPath } from "./nodeTypes";
import { type ModuleResolutionOptions } from "compiler/modulegraph/moduleResolution";
import { vfs } from "compiler/vfs";
import {
  clearDtsModuleGraphCache,
  loadDtsFile,
  type DtsModuleOptions,
  resolveRelativeDtsPath
} from "./dtsModuleGraph";
import { inlineTypeReferences } from "compiler/analysis/typeNames";
import { setAmbientClassImports, setDeclarationNamespaceInterfaces, type AmbientClassImport } from "compiler/modulegraph/importedSymbols";

export interface NodeModuleTypings {
  /** Root declaration file selected for the imported package or subpath. */
  typingsPath: string;
  /** All top-level declarations from the .d.ts (for externalDeclarations). */
  declarations: Statement[];
  /** Source file for each collected declaration, preserving reexport origins. */
  declarationEntries: NodeModuleDeclarationEntry[];
  /**
   * The name that the module's default/namespace export resolves to, i.e. the
   * right-hand side of `export = X` or the name of the sole top-level
   * namespace/class. Used to assign a named type to default and namespace
   * imports so members resolve in hover/completion.
   */
  defaultExportName: string | null;
}

export interface NodeModuleDeclarationEntry {
  statement: Statement;
  typingsPath: string;
  namespaceEntries?: readonly NodeModuleDeclarationEntry[];
  reexportedFrom?: readonly string[];
}

export type NodeModulePublicExportKind = "class" | "interface" | "type" | "function" | "variable";

export interface NodeModulePublicExport {
  name: string;
  kind: NodeModulePublicExportKind;
  typeOnly: boolean;
}

export interface NodeModulePublicExportsWorkCounters {
  publicExportFilesVisited: number;
}

export function nestedNodeModuleDeclarationEntries(
  entry: NodeModuleDeclarationEntry,
  namespace: NamespaceStatement
): readonly NodeModuleDeclarationEntry[] {
  return entry.namespaceEntries
    ?? namespace.body.body.map((statement) => ({ statement, typingsPath: entry.typingsPath }));
}

interface PackageTypes {
  exports?: Promise<NodeModulePublicExport[]>;
  // The null key selects the entire package, including support declarations.
  exact: Map<string | null, Promise<NodeModuleTypings | null>>;
  superset?: { wantedNames: Set<string>; result: NodeModuleTypings };
}

export interface NodeModuleTypingsWorkCounters {
  constructorModuleVisits?: number;
  selectiveTypingsBuilds?: number;
  selectiveTypingsExactCacheHits?: number;
  selectiveTypingsSupersetCacheHits?: number;
  typingsFileIndexBuilds?: number;
  typingsFileIndexCacheHits?: number;
  typingsFileIndexEdgeResolutions?: number;
}

interface TypingsFileIndex {
  ast: Program;
  directEntries: NodeModuleDeclarationEntry[];
  supportSpecifiers: string[];
  targetPathBySpecifier: Map<string, string | null>;
}

// A parsed declaration program identifies both its filesystem and its revision.
let packages = new WeakMap<Program, PackageTypes>();
let typingsFileIndexCache = new WeakMap<Program, Promise<TypingsFileIndex | null>>();

export function clearNodeModuleTypingsCache(): void {
  packages = new WeakMap();
  typingsFileIndexCache = new WeakMap();
  clearDtsModuleGraphCache();
  clearNodeModulesTypingsPathCache();
}

async function packageEntry(importerFilePath: string, packageName: string, options: ModuleResolutionOptions) {
  const activeVfs = options.vfs ?? vfs();
  const typingsPath = await resolveNodeModulesTypingsPath(importerFilePath, packageName, options);
  if (!typingsPath) return null;
  const stat = activeVfs.stat(typingsPath);
  const info = await stat;
  if (!info || info.isFile === false) return null;
  const graph: DtsModuleOptions = { ...options, vfs: activeVfs, fileStats: new Map([[typingsPath, stat]]) };
  const { ast } = await loadDtsFile(typingsPath, graph);
  if (!ast) return null;
  let entry = packages.get(ast);
  if (!entry) {
    entry = { exact: new Map<string | null, Promise<NodeModuleTypings | null>>() };
    packages.set(ast, entry);
  }
  return { typingsPath, graph, entry };
}

async function resolveReexportedTypingsPath(
  importerTypingsPath: string,
  specifier: string,
  options: DtsModuleOptions
): Promise<string | null> {
  if (specifier.startsWith(".")) {
    return resolveRelativeDtsPath(importerTypingsPath, specifier, options);
  }
  return resolveNodeModulesTypingsPath(importerTypingsPath, specifier, options);
}

async function getTypingsFileIndex(
  typingsPath: string,
  options: DtsModuleOptions,
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<TypingsFileIndex | null> {
  const { ast, references } = await loadDtsFile(typingsPath, options);
  if (!ast) return null;
  const cached = typingsFileIndexCache.get(ast);
  if (cached) {
    if (workCounters) {
      workCounters.typingsFileIndexCacheHits = (workCounters.typingsFileIndexCacheHits ?? 0) + 1;
    }
    return cached;
  }
  if (workCounters) {
    workCounters.typingsFileIndexBuilds = (workCounters.typingsFileIndexBuilds ?? 0) + 1;
  }
  const pending = (async (): Promise<TypingsFileIndex | null> => {
    const supportSpecifiers = [...new Set<string>([
      ...references,
      ...extractImportedTypingsSpecifiers(ast)
    ])];
    const edgeSpecifiers = [...new Set<string>([
      ...supportSpecifiers,
      ...ast.body.flatMap((statement) =>
        statement instanceof ExportStatement && (statement as ExportStatement).from?.value
          ? [(statement as ExportStatement).from!.value]
          : []
      )
    ])];
    if (workCounters) {
      workCounters.typingsFileIndexEdgeResolutions =
        (workCounters.typingsFileIndexEdgeResolutions ?? 0) + edgeSpecifiers.length;
    }
    const resolvedTargets = await Promise.all(edgeSpecifiers.map((specifier) =>
      resolveReexportedTypingsPath(typingsPath, specifier, options)
    ));
    return {
      ast,
      directEntries: ast.body.map((statement) => ({ statement, typingsPath })),
      supportSpecifiers,
      targetPathBySpecifier: new Map<string, string | null>(edgeSpecifiers.map((specifier, index) => [
        specifier,
        resolvedTargets[index] ?? null
      ]))
    };
  })();
  typingsFileIndexCache.set(ast, pending);
  try {
    return await pending;
  } catch (error) {
    typingsFileIndexCache.delete(ast);
    throw error;
  }
}

interface DeclarationTypeUse {
  statement: VarStatement | InterfaceStatement;
  moduleName: string;
  bindingName: string;
}

// Resolve relative paths in the source file first. Once resolved, several
// registries can share a traversal without sharing their local bindings.
export async function bindDeclarationTypeImports(
  sources: ReadonlyMap<VarStatement | InterfaceStatement, string>,
  options: ModuleResolutionOptions,
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<void> {
  const requests = new Map<string, Map<string, DeclarationTypeUse[]>>();
  for (const [statement, filePath] of sources) {
    const targets = new Map<string, string | null>();
    const types = statement instanceof VarStatement
      ? [statement.typeAnnotation]
      : statement.extendsTypes ?? [];
    for (const type of types) {
      for (const ref of inlineTypeReferences(type?.name ?? "")) {
        if (!targets.has(ref.moduleName)) {
          targets.set(ref.moduleName, await resolveReexportedTypingsPath(filePath, ref.moduleName, options));
        }
        const target = targets.get(ref.moduleName);
        if (!target) continue;
        const names = requests.get(target) ?? new Map<string, DeclarationTypeUse[]>();
        const users = names.get(ref.exportedName) ?? [];
        users.push({ statement, moduleName: ref.moduleName, bindingName: ref.bindingName });
        names.set(ref.exportedName, users);
        requests.set(target, names);
      }
    }
  }

  const constructors = new Map<VarStatement, Map<string, AmbientClassImport>>();
  const parents = new Map<InterfaceStatement, Map<string, InterfaceStatement>>();
  const interfaceSources = new Set<string>();
  for (const [target, names] of requests) {
    if (workCounters && [...names.values()].some(users => users.some(user => user.statement instanceof VarStatement))) {
      workCounters.constructorModuleVisits = (workCounters.constructorModuleVisits ?? 0) + 1;
    }
    const entries = await collectSelectiveTypingsDeclarations(target, new Set(names.keys()), options, new Set());
    for (const entry of entries) {
      if (!canBeReexportedFrom(entry, target)) continue;
      const declaration = reexportedDeclaration(entry);
      for (const name of nodeModuleExportedNames(entry)) {
        for (const { statement, bindingName, moduleName } of names.get(name) ?? []) {
          if (statement instanceof VarStatement && declaration instanceof ClassStatement) {
            const imports = constructors.get(statement) ?? new Map<string, AmbientClassImport>();
            imports.set(bindingName, { moduleName, declaration });
            constructors.set(statement, imports);
          } else if (statement instanceof InterfaceStatement && declaration instanceof InterfaceStatement) {
            const imports = parents.get(statement) ?? new Map<string, InterfaceStatement>();
            imports.set(bindingName, declaration);
            parents.set(statement, imports);
            interfaceSources.add(entry.typingsPath);
          }
        }
      }
    }
  }

  // Relative bases, including private interfaces, belong to the defining file.
  for (const filePath of interfaceSources) {
    const source = await getTypingsFileIndex(filePath, options);
    const siblings = new Map<string, InterfaceStatement>();
    for (const entry of source?.directEntries ?? []) {
      const local = reexportedDeclaration(entry);
      if (local instanceof InterfaceStatement) siblings.set(local.name.name, local);
    }
    for (const local of siblings.values()) {
      for (const parent of local.extendsTypes ?? []) setDeclarationNamespaceInterfaces(parent, siblings);
    }
  }
  for (const [statement, imports] of constructors) {
    setAmbientClassImports(statement, imports);
  }
  for (const [statement, imports] of parents) {
    for (const parent of statement.extendsTypes ?? []) {
      if (parent.name.includes("import(")) setDeclarationNamespaceInterfaces(parent, imports);
    }
  }
}

export async function collectDeclarationNamespaceInterfaces(
  filePath: string,
  options: ModuleResolutionOptions
): Promise<ReadonlyMap<string, InterfaceStatement>> {
  const interfaces = new Map<string, InterfaceStatement>();
  const owner = await getTypingsFileIndex(filePath, options);
  if (!owner) return interfaces;
  for (const statement of owner.ast.body) {
    if (!(statement instanceof ImportStatement) || !statement.namespaceImport) continue;
    const targetPath = owner.targetPathBySpecifier.get(statement.from.value);
    if (!targetPath) continue;
    const declarations = await getTypingsFileIndex(targetPath, options);
    for (const entry of declarations?.directEntries ?? []) {
      if (!(entry.statement instanceof ExportStatement)) continue;
      const declaration = entry.statement.declaration;
      if (declaration instanceof InterfaceStatement) {
        interfaces.set(`${statement.namespaceImport.name}.${declaration.name.name}`, declaration);
      }
    }
  }
  return interfaces;
}

/** Resolve an interface relative to its declaring module, including re-exported types. */
export async function resolveImportedNamespaceInterface(
  filePath: string,
  qualifiedName: string,
  options: ModuleResolutionOptions
): Promise<{ interfaceStatement: InterfaceStatement; filePath: string } | null> {
  const [namespace, name, nested] = qualifiedName.split(".");
  if (!namespace || !name || nested) return null;
  const owner = await getTypingsFileIndex(filePath, options);
  if (!owner) return null;
  for (const statement of owner.ast.body) {
    if (!(statement instanceof ImportStatement) || statement.namespaceImport?.name !== namespace) continue;
    const target = owner.targetPathBySpecifier.get(statement.from.value);
    if (!target) return null;
    const entries = await collectSelectiveTypingsDeclarations(target, new Set([name]), options, new Set());
    for (const entry of entries) {
      if (!canBeReexportedFrom(entry, target) || !nodeModuleExportedNames(entry).includes(name)) continue;
      const declaration = reexportedDeclaration(entry);
      if (declaration instanceof InterfaceStatement && entry.statement instanceof ExportStatement) {
        return { interfaceStatement: declaration, filePath: entry.typingsPath };
      }
    }
  }
  return null;
}

function extractImportedTypingsSpecifiers(ast: Program): string[] {
  const specifiers = new Set<string>();

  for (const statement of ast.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const importStatement = statement as ImportStatement;
    const specifier = importStatement.from?.value?.trim();
    if (specifier) {
      specifiers.add(specifier);
    }
  }

  return [...specifiers];
}

function asExportedTypingsEntry(
  entry: NodeModuleDeclarationEntry,
  exportingTypingsPath?: string
): NodeModuleDeclarationEntry {
  const reexportedFrom = exportingTypingsPath
    ? [...new Set([...(entry.reexportedFrom ?? []), exportingTypingsPath])]
    : entry.reexportedFrom;
  return {
    ...entry,
    statement: entry.statement instanceof ExportStatement
      ? entry.statement
      : new ExportStatement(entry.statement),
    ...(reexportedFrom ? { reexportedFrom } : {})
  };
}

function reexportedDeclaration(entry: NodeModuleDeclarationEntry): Statement {
  return entry.statement instanceof ExportStatement
    ? (entry.statement as ExportStatement).declaration ?? entry.statement
    : entry.statement;
}

function asAliasedExportedTypingsEntry(
  entry: NodeModuleDeclarationEntry,
  exportedName: string,
  localName: string,
  exportingTypingsPath?: string
): NodeModuleDeclarationEntry {
  if (exportedName === localName) {
    return asExportedTypingsEntry(entry, exportingTypingsPath);
  }
  const specifier: ExportSpecifier = new ExportSpecifier(new Identifier(exportedName), new Identifier(localName));
  return {
    ...entry,
    statement: new ExportStatement(reexportedDeclaration(entry), undefined, [specifier]),
    ...(exportingTypingsPath
      ? { reexportedFrom: [...new Set([...(entry.reexportedFrom ?? []), exportingTypingsPath])] }
      : {})
  };
}

function asNamespaceReexportedTypingsEntry(
  namespaceExport: Identifier,
  targetTypingsPath: string,
  entries: readonly NodeModuleDeclarationEntry[],
  exportingTypingsPath: string
): NodeModuleDeclarationEntry | null {
  const exportedEntries = entries.filter((entry) =>
    (entry.typingsPath === targetTypingsPath && entry.statement instanceof ExportStatement)
    || entry.reexportedFrom?.includes(targetTypingsPath)
  );
  const firstEntry = exportedEntries[0];
  if (!firstEntry) {
    return null;
  }
  const namespaceName: Identifier = new Identifier(namespaceExport.name);
  const namespaceEntries = exportedEntries.map((entry) => asExportedTypingsEntry(entry));
  const namespaceDeclaration: NamespaceStatement = new NamespaceStatement(
    "namespace",
    new BlockStatement(namespaceEntries.map((entry) => entry.statement)),
    undefined,
    undefined,
    [namespaceName]
  );
  return {
    statement: new ExportStatement(namespaceDeclaration),
    typingsPath: firstEntry.typingsPath,
    namespaceEntries,
    reexportedFrom: [exportingTypingsPath]
  };
}

function declarationNameFromStatement(statement: Statement): string | null {
  const declaration = statement instanceof ExportStatement
    ? (statement as ExportStatement).declaration ?? statement
    : statement;
  if (declaration instanceof NamespaceStatement) {
    return (declaration as NamespaceStatement).names?.[0]?.name ?? null;
  }
  const named = declaration as { name?: Identifier };
  return named.name instanceof Identifier ? named.name.name ?? null : null;
}

function nodeModuleDeclarationName(entry: NodeModuleDeclarationEntry): string | null {
  return declarationNameFromStatement(reexportedDeclaration(entry));
}

export function nodeModuleExportedNamesForStatement(statement: Statement): string[] {
  if (!(statement instanceof ExportStatement)) {
    const directName = declarationNameFromStatement(statement);
    return directName ? [directName] : [];
  }
  const exportStatement = statement as ExportStatement;
  if (exportStatement.namespaceExport) {
    return [exportStatement.namespaceExport.name];
  }
  if ((exportStatement.specifiers?.length ?? 0) > 0) {
    return exportStatement.specifiers!.map((specifier) => specifier.exported.name);
  }
  const directName = declarationNameFromStatement(statement);
  return directName ? [directName] : [];
}

function nodeModuleExportedNames(entry: NodeModuleDeclarationEntry): string[] {
  return nodeModuleExportedNamesForStatement(entry.statement);
}

export function canBeReexportedFrom(
  entry: NodeModuleDeclarationEntry,
  targetTypingsPath: string
): boolean {
  return entry.typingsPath === targetTypingsPath
    || entry.reexportedFrom?.includes(targetTypingsPath) === true;
}

async function collectSupportImports(
  index: TypingsFileIndex,
  typingsPath: string,
  declarations: NodeModuleDeclarationEntry[],
  collect: (target: string) => Promise<NodeModuleDeclarationEntry[]>
): Promise<void> {
  if (!index.supportSpecifiers.length) return;
  const forwardedExportNameByLocalName = new Map<string, string>();
  for (const statement of index.ast.body) {
    if (!(statement instanceof ExportStatement) || statement.from?.value) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      forwardedExportNameByLocalName.set(
        specifier.local?.name ?? specifier.exported.name,
        specifier.exported.name
      );
    }
  }
  for (const specifier of index.supportSpecifiers) {
    const targetTypingsPath = index.targetPathBySpecifier.get(specifier) ?? null;
    if (!targetTypingsPath) {
      continue;
    }
    const forwardedExportNameByImportedName = new Map<string, string>();
    for (const statement of index.ast.body) {
      if (!(statement instanceof ImportStatement) || statement.from?.value !== specifier) {
        continue;
      }
      for (const importedSpecifier of statement.specifiers) {
        const localName = (importedSpecifier.local ?? importedSpecifier.imported).name;
        const forwardedName = forwardedExportNameByLocalName.get(localName);
        if (forwardedName) {
          forwardedExportNameByImportedName.set(importedSpecifier.imported.name, forwardedName);
        }
      }
    }
    const supportDeclarations = await collect(targetTypingsPath);
    declarations.push(...supportDeclarations.map((entry) => {
      const declarationName = nodeModuleDeclarationName(entry);
      const forwardedName = declarationName && canBeReexportedFrom(entry, targetTypingsPath)
        ? forwardedExportNameByImportedName.get(declarationName)
        : undefined;
      return declarationName && forwardedName
        ? asAliasedExportedTypingsEntry(entry, forwardedName, declarationName, typingsPath)
        : entry;
    }));
  }
}

async function collectTypingsDeclarations(
  typingsPath: string,
  options: DtsModuleOptions,
  visited: Set<string>,
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<NodeModuleDeclarationEntry[]> {
  if (visited.has(typingsPath)) {
    return [];
  }
  visited.add(typingsPath);

  const index = await getTypingsFileIndex(typingsPath, options, workCounters);
  if (!index) {
    return [];
  }
  const declarations = [...index.directEntries];
  await collectSupportImports(index, typingsPath, declarations, (target) =>
    collectTypingsDeclarations(target, options, visited, workCounters)
  );
  for (const statement of index.ast.body) {
    if (!(statement instanceof ExportStatement)) {
      continue;
    }
    const exportStatement = statement as ExportStatement;
    if (!exportStatement.from?.value || (!exportStatement.exportAll && (!exportStatement.specifiers || exportStatement.specifiers.length === 0))) {
      continue;
    }
    const targetTypingsPath = index.targetPathBySpecifier.get(exportStatement.from.value) ?? null;
    if (!targetTypingsPath) {
      continue;
    }
    const newlyCollectedReexports = await collectTypingsDeclarations(targetTypingsPath, options, visited, workCounters);
    const reexportedDeclarations = newlyCollectedReexports.length > 0
      ? newlyCollectedReexports
      : declarations.filter((entry) => canBeReexportedFrom(entry, targetTypingsPath));
    if (exportStatement.exportAll) {
      if (exportStatement.namespaceExport) {
        const namespaceEntry = asNamespaceReexportedTypingsEntry(
          exportStatement.namespaceExport,
          targetTypingsPath,
          reexportedDeclarations,
          typingsPath
        );
        if (namespaceEntry) {
          declarations.push(namespaceEntry);
        }
      } else {
        declarations.push(...reexportedDeclarations.map((entry) =>
          canBeReexportedFrom(entry, targetTypingsPath)
            ? asExportedTypingsEntry(entry, typingsPath)
            : entry
        ));
      }
      continue;
    }
    const exportedNameByLocalName = new Map<string, string>();
    for (const specifier of exportStatement.specifiers ?? []) {
      const localName = specifier.local?.name ?? specifier.exported.name;
      exportedNameByLocalName.set(localName, specifier.exported.name);
      exportedNameByLocalName.set(specifier.exported.name, specifier.exported.name);
    }
    for (const entry of reexportedDeclarations) {
      const declarationName = nodeModuleDeclarationName(entry);
      const exportedName = declarationName && canBeReexportedFrom(entry, targetTypingsPath)
        ? exportedNameByLocalName.get(declarationName)
        : undefined;
      if (declarationName && exportedName) {
        declarations.push(asAliasedExportedTypingsEntry(entry, exportedName, declarationName, typingsPath));
        continue;
      }
      declarations.push(entry);
    }
  }

  return declarations;
}

async function collectSelectiveTypingsDeclarations(
  typingsPath: string,
  exportedNamesWanted: ReadonlySet<string>,
  options: DtsModuleOptions,
  visited: Set<string>,
  includeAllTopLevel = false,
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<NodeModuleDeclarationEntry[]> {
  const visitKey = includeAllTopLevel
    ? `${typingsPath}\0support`
    : `${typingsPath}\0wanted:${[...exportedNamesWanted].sort().join(",")}`;
  if (visited.has(visitKey)) {
    return [];
  }
  visited.add(visitKey);

  const index = await getTypingsFileIndex(typingsPath, options, workCounters);
  if (!index) {
    return [];
  }
  const declarations: NodeModuleDeclarationEntry[] = [];
  const directNamedEntries = index.directEntries;
  const fileDirectlyDefinesWantedName = directNamedEntries.some((entry) => {
    const exportedNames = nodeModuleExportedNames(entry);
    return exportedNames.some((name) => exportedNamesWanted.has(name));
  });
  const followAllNamedReexports = includeAllTopLevel || fileDirectlyDefinesWantedName;

  if (followAllNamedReexports) {
    declarations.push(...directNamedEntries);
  }

  await collectSupportImports(index, typingsPath, declarations, (target) =>
    collectSelectiveTypingsDeclarations(target, exportedNamesWanted, options, visited, true, workCounters)
  );

  // An entry point can augment a global even if it only re-exports
  // the requested symbol. Keep its private declarations out of scope.
  if (!followAllNamedReexports) {
    for (const entry of directNamedEntries) {
      if (entry.statement instanceof NamespaceStatement && entry.statement.globalAugmentation) {
        declarations.push(entry);
      }
    }
  }

  for (const statement of index.ast.body) {
    if (!(statement instanceof ExportStatement)) {
      continue;
    }
    const exportStatement = statement as ExportStatement;
    if (!exportStatement.from?.value) {
      continue;
    }
    const targetTypingsPath = index.targetPathBySpecifier.get(exportStatement.from.value) ?? null;
    if (!targetTypingsPath) {
      continue;
    }

    // A type import already collected this module in full, including
    // forwarded imports. A selective revisit can only see the specifiers
    // after their underlying declarations have been marked visited.
    const reuseSupport = index.supportSpecifiers.includes(exportStatement.from.value);
    if (exportStatement.exportAll) {
      if (exportStatement.namespaceExport && !includeAllTopLevel && !exportedNamesWanted.has(exportStatement.namespaceExport.name)) {
        continue;
      }
      const newlyCollectedReexports = reuseSupport ? [] : await collectSelectiveTypingsDeclarations(
        targetTypingsPath,
        exportedNamesWanted,
        options,
        visited,
        includeAllTopLevel || Boolean(exportStatement.namespaceExport),
        workCounters
      );
      const reexportedDeclarations = newlyCollectedReexports.length > 0
        ? newlyCollectedReexports
        : declarations.filter((entry) => canBeReexportedFrom(entry, targetTypingsPath));
      if (exportStatement.namespaceExport) {
        const namespaceEntry = asNamespaceReexportedTypingsEntry(
          exportStatement.namespaceExport,
          targetTypingsPath,
          reexportedDeclarations,
          typingsPath
        );
        if (namespaceEntry) {
          declarations.push(namespaceEntry);
        }
      } else {
        declarations.push(...reexportedDeclarations.map((entry) =>
          canBeReexportedFrom(entry, targetTypingsPath)
            ? asExportedTypingsEntry(entry, typingsPath)
            : entry
        ));
      }
      continue;
    }

    const exportedNameByLocalName = new Map<string, string>();
    for (const specifier of exportStatement.specifiers ?? []) {
      if (!followAllNamedReexports && !exportedNamesWanted.has(specifier.exported.name)) {
        continue;
      }
      const localName = specifier.local?.name ?? specifier.exported.name;
      exportedNameByLocalName.set(localName, specifier.exported.name);
      exportedNameByLocalName.set(specifier.exported.name, specifier.exported.name);
    }
    if (exportedNameByLocalName.size === 0) {
      continue;
    }

    const newlyCollectedReexports = reuseSupport ? [] : await collectSelectiveTypingsDeclarations(
      targetTypingsPath,
      new Set(exportedNameByLocalName.keys()),
      options,
      visited,
      false,
      workCounters
    );
    const reexportedDeclarations = newlyCollectedReexports.length > 0
      ? newlyCollectedReexports
      : declarations.filter((entry) => canBeReexportedFrom(entry, targetTypingsPath));
    for (const entry of reexportedDeclarations) {
      const declarationName = nodeModuleDeclarationName(entry);
      const exportedName = declarationName && canBeReexportedFrom(entry, targetTypingsPath)
        ? exportedNameByLocalName.get(declarationName)
        : undefined;
      if (declarationName && exportedName) {
        declarations.push(asAliasedExportedTypingsEntry(entry, exportedName, declarationName, typingsPath));
        continue;
      }
      declarations.push(entry);
    }
  }

  return declarations;
}

/**
 * Detect the `export = X` name from a TypeScript declaration file. The
 * vexa parser represents `export = moment` as a top-level `ExprStatement`
 * whose expression is the exported `Identifier`.
 */
function detectExportEqualsName(ast: Program): string | null {
  for (const stmt of ast.body) {
    if (stmt instanceof ExportStatement) {
      const exportStatement = stmt as ExportStatement;
      const declaration = exportStatement.declaration;
      if (exportStatement.isDefault === true && declaration instanceof FunctionStatement) {
        return (declaration as FunctionStatement).name.name;
      }
    }
    if (stmt instanceof ExprStatement) {
      const expr = (stmt as ExprStatement).expression;
      if (expr && expr instanceof Identifier) {
        return (expr as Identifier).name;
      }
    }
  }
  return null;
}

/**
 * Find the name of the first top-level namespace whose name matches a
 * top-level function, which is the common pattern for dual function+namespace
 * exports (like moment).
 */
function detectNamespaceName(ast: Program): string | null {
  const functionNames = new Set<string>();
  for (const stmt of ast.body) {
    if (stmt instanceof FunctionStatement) {
      const name = (stmt as FunctionStatement).name?.name;
      if (name) functionNames.add(name);
    }
  }
  for (const stmt of ast.body) {
    if (stmt instanceof NamespaceStatement) {
      const ns = stmt as { names?: { name: string }[] };
      const name = ns.names?.[0]?.name;
      if (name && functionNames.has(name)) return name;
    }
  }
  return null;
}

function publicExportKind(statement: Statement): NodeModulePublicExportKind | null {
  const declaration = statement instanceof ExportStatement
    ? (statement as ExportStatement).declaration
    : statement;
  if (declaration instanceof ClassStatement) return "class";
  if (declaration instanceof InterfaceStatement) return "interface";
  if (declaration instanceof TypeAliasStatement) return "type";
  if (declaration instanceof FunctionStatement) return "function";
  if (declaration instanceof VarStatement) return "variable";
  if (declaration instanceof NamespaceStatement) return "variable";
  return null;
}

function pushPublicExport(
  target: NodeModulePublicExport[],
  seen: Set<string>,
  entry: NodeModulePublicExport
): void {
  const key = `${entry.name}\0${entry.kind}`;
  if (seen.has(key)) return;
  seen.add(key);
  target.push(entry);
}

async function collectNodeModulePublicExports(
  typingsPath: string,
  options: ModuleResolutionOptions,
  visiting: Set<string>,
  collectedByPath: Map<string, NodeModulePublicExport[]>,
  workCounters?: NodeModulePublicExportsWorkCounters
): Promise<NodeModulePublicExport[]> {
  const cached = collectedByPath.get(typingsPath);
  if (cached) return cached;
  if (visiting.has(typingsPath)) return [];
  visiting.add(typingsPath);
  if (workCounters) workCounters.publicExportFilesVisited += 1;

  const { ast } = await loadDtsFile(typingsPath, options);
  if (!ast) {
    visiting.delete(typingsPath);
    collectedByPath.set(typingsPath, []);
    return [];
  }

  const results: NodeModulePublicExport[] = [];
  const seen = new Set<string>();
  const localKindByName = new Map<string, NodeModulePublicExportKind>();
  const importedBindingByLocalName = new Map<string, {
    importedName: string;
    specifier: string;
    typeOnly: boolean;
  }>();
  for (const statement of ast.body) {
    const name = declarationNameFromStatement(statement);
    const kind = publicExportKind(statement);
    if (name && kind) localKindByName.set(name, kind);
    if (!(statement instanceof ImportStatement)) continue;
    for (const importedSpecifier of statement.specifiers) {
      importedBindingByLocalName.set(
        (importedSpecifier.local ?? importedSpecifier.imported).name,
        {
          importedName: importedSpecifier.imported.name,
          specifier: statement.from.value,
          typeOnly: statement.typeOnly === true || importedSpecifier.typeOnly === true
        }
      );
    }
  }

  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement)) continue;
    const exportStatement = statement as ExportStatement;
    if (exportStatement.isDefault === true) continue;

    const directName = declarationNameFromStatement(exportStatement);
    const directKind = publicExportKind(exportStatement);
    if (directName && directKind) {
      pushPublicExport(results, seen, {
        name: directName,
        kind: directKind,
        typeOnly: exportStatement.typeOnly === true || directKind === "interface" || directKind === "type"
      });
    }

    if (!exportStatement.from?.value) {
      for (const specifier of exportStatement.specifiers ?? []) {
        const localName = specifier.local?.name ?? specifier.exported.name;
        const importedBinding = importedBindingByLocalName.get(localName);
        const importedTargetPath = importedBinding
          ? await resolveReexportedTypingsPath(typingsPath, importedBinding.specifier, options)
          : null;
        const importedTarget = importedTargetPath
          ? (await collectNodeModulePublicExports(
              importedTargetPath,
              options,
              visiting,
              collectedByPath,
              workCounters
            )).find((entry) => entry.name === importedBinding?.importedName)
          : undefined;
        const kind = localKindByName.get(localName)
          ?? importedTarget?.kind
          ?? (exportStatement.typeOnly === true || specifier.typeOnly === true ? "type" : "variable");
        pushPublicExport(results, seen, {
          name: specifier.exported.name,
          kind,
          typeOnly: exportStatement.typeOnly === true
            || specifier.typeOnly === true
            || importedBinding?.typeOnly === true
            || importedTarget?.typeOnly === true
            || kind === "interface"
            || kind === "type"
        });
      }
      continue;
    }

    const targetPath = await resolveReexportedTypingsPath(
      typingsPath,
      exportStatement.from.value,
      options
    );
    if (!targetPath) continue;
    if (exportStatement.exportAll && exportStatement.namespaceExport) {
      pushPublicExport(results, seen, {
        name: exportStatement.namespaceExport.name,
        kind: "variable",
        typeOnly: false
      });
      continue;
    }

    const targetExports = await collectNodeModulePublicExports(
      targetPath,
      options,
      visiting,
      collectedByPath,
      workCounters
    );
    if (exportStatement.exportAll) {
      for (const entry of targetExports) pushPublicExport(results, seen, entry);
      continue;
    }

    const targetByName = new Map(targetExports.map((entry) => [entry.name, entry]));
    for (const specifier of exportStatement.specifiers ?? []) {
      const localName = specifier.local?.name ?? specifier.exported.name;
      const target = targetByName.get(localName);
      const kind = target?.kind ?? (exportStatement.typeOnly === true ? "type" : "variable");
      pushPublicExport(results, seen, {
        name: specifier.exported.name,
        kind,
        typeOnly: exportStatement.typeOnly === true || target?.typeOnly === true || kind === "interface" || kind === "type"
      });
    }
  }
  visiting.delete(typingsPath);
  collectedByPath.set(typingsPath, results);
  return results;
}

/**
 * Lists only names exposed by a package's public declaration surface. This
 * follows re-export edges but deliberately ignores ordinary support imports
 * and referenced implementation types, which are irrelevant to auto-import
 * discovery and are loaded later if the user actually imports a symbol.
 */
export async function getNodeModulePublicExports(
  importerFilePath: string,
  packageName: string,
  options: ModuleResolutionOptions = {},
  workCounters?: NodeModulePublicExportsWorkCounters
): Promise<NodeModulePublicExport[]> {
  const resolved = await packageEntry(importerFilePath, packageName, options);
  if (!resolved) return [];
  const { typingsPath, graph, entry } = resolved;
  if (entry.exports) return entry.exports;
  const pending = collectNodeModulePublicExports(
    typingsPath, graph, new Set<string>(), new Map<string, NodeModulePublicExport[]>(), workCounters
  );
  entry.exports = pending;
  try {
    return await pending;
  } catch (error) {
    delete entry.exports;
    throw error;
  }
}

export async function getNodeModuleTypings(
  importerFilePath: string,
  packageName: string,
  options: ModuleResolutionOptions = {},
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<NodeModuleTypings | null> {
  return getNodeModuleTypingsForImportNames(importerFilePath, packageName, null, options, workCounters);
}

export async function getNodeModuleTypingsForImportNames(
  importerFilePath: string,
  packageName: string,
  wantedNames: ReadonlySet<string> | null,
  options: ModuleResolutionOptions = {},
  workCounters?: NodeModuleTypingsWorkCounters
): Promise<NodeModuleTypings | null> {
  const resolved = await packageEntry(importerFilePath, packageName, options);
  if (!resolved) return null;
  const { typingsPath, graph, entry } = resolved;
  const cacheKey = wantedNames ? [...wantedNames].sort().join("\0") : null;
  const cached = entry.exact.get(cacheKey);
  if (cached) {
    if (wantedNames && workCounters) {
      workCounters.selectiveTypingsExactCacheHits = (workCounters.selectiveTypingsExactCacheHits ?? 0) + 1;
    }
    return cached;
  }

  const superset = entry.superset;
  if (wantedNames && superset && [...wantedNames].every(name => superset.wantedNames.has(name))) {
    if (workCounters) {
      workCounters.selectiveTypingsSupersetCacheHits = (workCounters.selectiveTypingsSupersetCacheHits ?? 0) + 1;
    }
    entry.exact.set(cacheKey, Promise.resolve(superset.result));
    return superset.result;
  }
  const names = wantedNames ? new Set<string>([...(superset?.wantedNames ?? []), ...wantedNames]) : undefined;
  if (names && workCounters) {
    workCounters.selectiveTypingsBuilds = (workCounters.selectiveTypingsBuilds ?? 0) + 1;
  }
  const pending = collectModuleTypings(typingsPath, packageName, graph, workCounters, names);
  entry.exact.set(cacheKey, pending);
  try {
    const result = await pending;
    if (result && names) entry.superset = { wantedNames: names, result };
    if (!result) entry.exact.delete(cacheKey);
    return result;
  } catch (error) {
    entry.exact.delete(cacheKey);
    throw error;
  }
}

async function collectModuleTypings(
  typingsPath: string,
  packageName: string,
  options: DtsModuleOptions,
  workCounters?: NodeModuleTypingsWorkCounters,
  wantedNames?: ReadonlySet<string>
): Promise<NodeModuleTypings | null> {
  const root = await getTypingsFileIndex(typingsPath, options, workCounters);
  if (!root) return null;
  const declarationEntries = wantedNames
    ? await collectSelectiveTypingsDeclarations(typingsPath, wantedNames, options, new Set<string>(), false, workCounters)
    : await collectTypingsDeclarations(typingsPath, options, new Set<string>(), workCounters);
  return {
    typingsPath,
    declarations: declarationEntries.map((entry) => entry.statement),
    declarationEntries,
    defaultExportName: detectExportEqualsName(root.ast) ?? detectNamespaceName(root.ast) ?? packageName
  };
}
