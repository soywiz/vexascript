import { ArrowFunctionExpression, BlockStatement, CallExpression, ClassStatement, ExportStatement, ExprStatement, Identifier, ImportStatement, NamespaceStatement } from "compiler/syntax/ast";
import type { Program, Statement } from "compiler/syntax/ast";
import { setAmbientClassImports, type AmbientClassImport } from "compiler/modulegraph/importedSymbols";

import {
  clearDtsModuleGraphCache,
  type DtsFile, loadDtsFile
} from "./dtsModuleGraph";
import { resolveNodeModulesTypingsPath } from "./nodeTypes";
import { dirname, resolve } from "compiler/utils/path";
import { vfs, type Vfs } from "compiler/vfs";

export interface AmbientModuleLocation {
  filePath: string;
  line: number;
  character: number;
}

export interface AmbientTypesResult {
  globalDeclarations: Statement[];
  globalDeclarationLocations: Map<Statement, AmbientModuleLocation>;
  moduleDeclarations: Map<string, Statement[]>;
  moduleDeclarationLocations: Map<string, AmbientModuleLocation>;
}

/**
 * Scans ambient module declarations for an `export = name` pattern (represented
 * as an ExprStatement whose expression is an Identifier) and returns the
 * identifier name. Used by both cross-file navigation and signature help to
 * follow the ambient module's export alias.
 */
export function detectAmbientExportEqualsName(declarations: readonly Statement[]): string | null {
  for (const statement of declarations) {
    if (!(statement instanceof ExprStatement)) {
      continue;
    }
    const expression = (statement as ExprStatement).expression;
    if (expression instanceof Identifier) {
      return (expression as Identifier).name;
    }
  }
  return null;
}

/**
 * Scans ambient module declarations for a NamespaceStatement with the given
 * name and returns its body statements. Used by both cross-file navigation and
 * signature help to look up members within an ambient namespace.
 */
export function findAmbientNamespaceBody(
  declarations: readonly Statement[],
  namespaceName: string
): Statement[] | null {
  const body: Statement[] = [];
  for (const statement of declarations) {
    const candidate =
      statement instanceof ExportStatement
        ? (statement as ExportStatement).declaration ?? statement
        : statement;
    if (!(candidate instanceof NamespaceStatement)) {
      continue;
    }
    const namespaceStatement = candidate as NamespaceStatement;
    if (namespaceStatement.names?.[0]?.name === namespaceName) {
      body.push(...namespaceStatement.body.body);
    }
  }
  return body.length > 0 ? body : null;
}

interface AmbientProject {
  entries: readonly AmbientTypesResult[];
  result: AmbientTypesResult;
}

let entries = new WeakMap<Program, AmbientTypesResult>();
let projects = new WeakMap<Vfs, Map<string, AmbientProject>>();

export function clearAmbientTypesCache(): void {
  entries = new WeakMap();
  projects = new WeakMap();
  clearDtsModuleGraphCache();
}

async function parseAndCollect(
  filePath: string,
  visited: Set<string>,
  globalDeclarations: Statement[],
  globalDeclarationLocations: Map<Statement, AmbientModuleLocation>,
  moduleDeclarations: Map<string, Statement[]>,
  moduleDeclarationLocations: Map<string, AmbientModuleLocation>,
  lexicalScopes: Map<Statement, readonly Statement[]>,
  vfs: Vfs,
  parsed?: DtsFile
): Promise<void> {
  if (visited.has(filePath)) {
    return;
  }
  visited.add(filePath);

  const { ast, references } = parsed ?? await loadDtsFile(filePath, { vfs });

  // Follow /// <reference path="..."> directives before adding statements from this file
  const dir = dirname(filePath);
  for (const refPath of references) {
    await parseAndCollect(
      resolve(dir, refPath),
      visited,
      globalDeclarations,
      globalDeclarationLocations,
      moduleDeclarations,
      moduleDeclarationLocations,
      lexicalScopes,
      vfs
    );
  }

  if (!ast) {
    return;
  }

  for (const stmt of ast.body) {
    if (stmt instanceof NamespaceStatement) {
      const ns = stmt as NamespaceStatement;
      if (ns.externalModuleName) {
        const name = ns.externalModuleName.value;
        const moduleBody: Statement[] = [];
        for (const moduleStatement of ns.body.body) {
          const globalBlockStatements = extractGlobalBlockStatements(moduleStatement);
          if (globalBlockStatements) {
            for (const globalStatement of globalBlockStatements) {
              globalDeclarations.push(globalStatement);
              lexicalScopes.set(globalStatement, ns.body.body);
              if (!globalDeclarationLocations.has(globalStatement)) {
                globalDeclarationLocations.set(globalStatement, {
                  filePath,
                  line: globalStatement.firstToken?.range.start.line ?? 0,
                  character: globalStatement.firstToken?.range.start.column ?? 0
                });
              }
            }
            continue;
          }
          moduleBody.push(moduleStatement);
          lexicalScopes.set(moduleStatement, ns.body.body);
        }
        const existing = moduleDeclarations.get(name);
        if (existing) {
          existing.push(...moduleBody);
        } else {
          moduleDeclarations.set(name, [...moduleBody]);
        }
        if (!moduleDeclarationLocations.has(name)) {
          moduleDeclarationLocations.set(name, {
            filePath,
            line: ns.firstToken?.range.start.line ?? 0,
            character: ns.firstToken?.range.start.column ?? 0
          });
        }
        continue;
      }
    }
    const globalBlockStatements = extractGlobalBlockStatements(stmt);
    if (globalBlockStatements) {
      for (const globalStatement of globalBlockStatements) {
        globalDeclarations.push(globalStatement);
        lexicalScopes.set(globalStatement, ast.body);
        if (!globalDeclarationLocations.has(globalStatement)) {
          globalDeclarationLocations.set(globalStatement, {
            filePath,
            line: globalStatement.firstToken?.range.start.line ?? 0,
            character: globalStatement.firstToken?.range.start.column ?? 0
          });
        }
      }
      continue;
    }
    globalDeclarations.push(stmt);
    if (!globalDeclarationLocations.has(stmt)) {
      globalDeclarationLocations.set(stmt, {
        filePath,
        line: stmt.firstToken?.range.start.line ?? 0,
        character: stmt.firstToken?.range.start.column ?? 0
      });
    }
  }
}

function extractGlobalBlockStatements(statement: Statement): Statement[] | null {
  if (!(statement instanceof ExprStatement)) {
    return null;
  }
  const expression = (statement as ExprStatement).expression;
  if (!(expression instanceof CallExpression)) {
    return null;
  }
  const call = expression as CallExpression;
  if (!(call.callee instanceof Identifier)) {
    return null;
  }
  const callee = call.callee as unknown as { name: string };
  if (callee.name !== "global") {
    return null;
  }
  const body = call.args[0];
  if (!(body instanceof ArrowFunctionExpression)) {
    return null;
  }
  const block = (body as ArrowFunctionExpression).body;
  if (!(block instanceof BlockStatement)) {
    return null;
  }
  return [...(block as BlockStatement).body];
}

function ambientClassImports(
  scope: readonly Statement[],
  moduleDeclarations: ReadonlyMap<string, Statement[]>
): ReadonlyMap<string, AmbientClassImport> {
  const imports = new Map<string, AmbientClassImport>();
  for (const statement of scope) {
    if (!(statement instanceof ImportStatement)) continue;
    const moduleName = statement.from.value;
    const alternateName = moduleName.startsWith("node:") ? moduleName.slice(5) : `node:${moduleName}`;
    for (const name of [moduleName, alternateName]) {
      const declarations = moduleDeclarations.get(name) ?? [];
      const exportEquals = detectAmbientExportEqualsName(declarations);
      const exportNamespace = exportEquals && findAmbientNamespaceBody(declarations, exportEquals);
      for (const candidate of [...declarations, ...(exportNamespace || [])]) {
        const declaration = candidate instanceof ExportStatement ? candidate.declaration : candidate;
        if (!(declaration instanceof ClassStatement)) continue;
        const exportedName = declaration.name.name;
        for (const specifier of statement.specifiers) {
          if (specifier.imported.name === exportedName) {
            const alias = (specifier.local ?? specifier.imported).name;
            if (!imports.has(alias)) imports.set(alias, { moduleName: name, declaration });
          }
        }
        if (statement.namespaceImport) {
          const alias = `${statement.namespaceImport.name}.${exportedName}`;
          if (!imports.has(alias)) imports.set(alias, { moduleName: name, declaration });
        }
      }
    }
  }
  return imports;
}

async function loadFromEntry(entryPath: string, vfs: Vfs, parsed: DtsFile): Promise<AmbientTypesResult> {
  const globalDeclarations: Statement[] = [];
  const globalDeclarationLocations = new Map<Statement, AmbientModuleLocation>();
  const moduleDeclarations = new Map<string, Statement[]>();
  const moduleDeclarationLocations = new Map<string, AmbientModuleLocation>();
  const lexicalScopes = new Map<Statement, readonly Statement[]>();
  await parseAndCollect(
    entryPath,
    new Set(),
    globalDeclarations,
    globalDeclarationLocations,
    moduleDeclarations,
    moduleDeclarationLocations,
    lexicalScopes,
    vfs,
    parsed
  );
  const importsByScope = new Map<readonly Statement[], ReadonlyMap<string, AmbientClassImport>>();
  for (const [statement, scope] of lexicalScopes) {
    let imports = importsByScope.get(scope);
    if (!imports) {
      imports = ambientClassImports(scope, moduleDeclarations);
      importsByScope.set(scope, imports);
    }
    if (imports.size > 0) setAmbientClassImports(statement, imports);
  }
  return { globalDeclarations, globalDeclarationLocations, moduleDeclarations, moduleDeclarationLocations };
}

async function ambientEntry(
  importerFilePath: string,
  typeEntry: string,
  activeVfs: Vfs
): Promise<string | null> {
  if (
    typeEntry.startsWith("/")
    || typeEntry.startsWith(".")
    || typeEntry.includes("/")
    || typeEntry.includes("\\")
    || typeEntry.endsWith(".d.ts")
  ) {
    const directPath = typeEntry.startsWith("/")
      ? typeEntry
      : resolve(dirname(importerFilePath), typeEntry);
    return await activeVfs.fileExists(directPath) ? directPath : null;
  }

  return await resolveNodeModulesTypingsPath(importerFilePath, typeEntry, { vfs: activeVfs });
}

/**
 * Loads ambient type declarations for the packages listed in project config
 * `compilerOptions.types` (e.g. `["node"]`). For each entry:
 *  - Resolves the runtime package's own declaration entry from node_modules when
 *    the package publishes `types`/`typings`.
 *  - Falls back to the corresponding @types package from node_modules up the tree.
 *  - Recursively follows `/// <reference path>` directives.
 *  - Splits statements into global declarations and per-module declarations
 *    (from `declare module "name" { ... }` blocks).
 *
 * Results are cached by entry .d.ts path + mtime.
 */
export async function loadAmbientTypesForProject(
  importerFilePath: string | null,
  types: string[],
  options: { vfs?: Vfs } = {}
): Promise<AmbientTypesResult> {
  const activeVfs = options.vfs ?? vfs();
  const globalDeclarations: Statement[] = [];
  const globalDeclarationLocations = new Map<Statement, AmbientModuleLocation>();
  const moduleDeclarations = new Map<string, Statement[]>();
  const moduleDeclarationLocations = new Map<string, AmbientModuleLocation>();

  if (!importerFilePath || types.length === 0) {
    return { globalDeclarations, globalDeclarationLocations, moduleDeclarations, moduleDeclarationLocations };
  }

  const resolvedEntries: Array<{ entryPath: string; result: AmbientTypesResult }> = [];
  for (const typePkg of types) {
    const entryPath = await ambientEntry(importerFilePath, typePkg, activeVfs);
    if (!entryPath) {
      continue;
    }

    const parsed = await loadDtsFile(entryPath, { vfs: activeVfs });
    const cached = parsed.ast && entries.get(parsed.ast);
    const result = cached ?? await loadFromEntry(entryPath, activeVfs, parsed);
    if (!cached && parsed.ast) entries.set(parsed.ast, result);
    resolvedEntries.push({ entryPath, result });
  }

  if (resolvedEntries.length === 1) return resolvedEntries[0]!.result;
  let cache = projects.get(activeVfs);
  if (!cache) {
    cache = new Map<string, AmbientProject>();
    projects.set(activeVfs, cache);
  }
  const key = resolvedEntries.map(entry => entry.entryPath).join("\0");
  const cached = cache.get(key);
  if (cached && resolvedEntries.every((entry, index) => entry.result === cached.entries[index])) return cached.result;

  for (const { result } of resolvedEntries) {
    for (const stmt of result.globalDeclarations) {
      globalDeclarations.push(stmt);
    }
    for (const [stmt, loc] of result.globalDeclarationLocations) {
      if (!globalDeclarationLocations.has(stmt)) {
        globalDeclarationLocations.set(stmt, loc);
      }
    }
    for (const [name, stmts] of result.moduleDeclarations) {
      const existing = moduleDeclarations.get(name);
      if (existing) {
        existing.push(...stmts);
      } else {
        moduleDeclarations.set(name, [...stmts]);
      }
    }
    for (const [name, loc] of result.moduleDeclarationLocations) {
      if (!moduleDeclarationLocations.has(name)) {
        moduleDeclarationLocations.set(name, loc);
      }
    }
  }

  const projectResult = { globalDeclarations, globalDeclarationLocations, moduleDeclarations, moduleDeclarationLocations };
  cache.set(key, { entries: resolvedEntries.map(entry => entry.result), result: projectResult });
  return projectResult;
}
