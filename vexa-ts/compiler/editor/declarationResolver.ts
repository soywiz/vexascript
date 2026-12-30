import { ClassStatement, ExportStatement, FunctionStatement, ImportStatement, InterfaceStatement, NodeKind, VarStatement } from "compiler/syntax/ast";
import type { AnnotationStatement, EnumStatement, Identifier, Program, StringLiteral, Statement, TypeAliasStatement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import { extname } from "compiler/utils/path";
import {
  getEcmaScriptRuntimeProgram,
  getVexaScriptRuntimeDeclarationFilePath,
  getVexaScriptRuntimeProgram
} from "compiler/runtime/ecmascriptDeclarations";
import { ensureDomProgram, getDomDeclarationFilePath } from "compiler/runtime/domDeclarations";
import { loadProject } from "compiler/project/project";
import {
  getProjectSessionForFilePath,
  scanProjectMyFiles,
  type ProjectContext
} from "./projectAnalysis";
import type { DeclarationLocation } from "./analysisSession";
import { getNodeModuleTypings } from "./nodeModulesTypings";

export type NamedTopLevelDeclaration =
  | AnnotationStatement
  | ClassStatement
  | InterfaceStatement
  | EnumStatement
  | TypeAliasStatement
  | FunctionStatement;

export type ResolvedTopLevelDeclaration<T extends Statement = Statement> = {
  declaration: T;
  filePath: string;
};

export type TopLevelDeclarationPredicate<T extends Statement> = (statement: Statement) => statement is T;

export interface ResolveTopLevelDeclarationOptions<T extends Statement> extends ProjectContext {
  ast: Program;
  name: string;
  currentFilePath: string | null;
  predicate: TopLevelDeclarationPredicate<T>;
  externalDeclarations?: readonly Statement[] | undefined;
  externalDeclarationLocations?: ReadonlyMap<Statement, DeclarationLocation> | undefined;
  includeRuntime?: boolean;
  sourceRoots?: string[];
}

export function isClassStatement(statement: Statement): statement is ClassStatement {
  return statement instanceof ClassStatement;
}

export function isInterfaceStatement(statement: Statement): statement is InterfaceStatement {
  return statement instanceof InterfaceStatement;
}

export function topLevelDeclarationNames(statement: Statement): string[] {
  if (statement instanceof VarStatement) {
    const varStatement = statement as VarStatement;
    if (varStatement.receiverType && varStatement.name) {
      return bindingIdentifiers(varStatement.name).map((identifier) => identifier.name);
    }
  }
  if (statement instanceof FunctionStatement) {
    const functionStatement = statement as FunctionStatement;
    if (functionStatement.receiverType && functionStatement.name) {
      return [functionStatement.name.name];
    }
  }
  const declaration = unwrapExportedDeclaration(statement);
  if (!declaration) {
    return [];
  }

  switch (declaration.kind) {
    case NodeKind.ClassStatement:
    case NodeKind.AnnotationStatement:
    case NodeKind.InterfaceStatement:
    case NodeKind.EnumStatement:
    case NodeKind.TypeAliasStatement:
    case NodeKind.FunctionStatement: {
      const name = (declaration as NamedTopLevelDeclaration).name;
      return name ? [name.name] : [];
    }
    case NodeKind.VarStatement: {
      const variableStatement = declaration as VarStatement;
      return [
        ...bindingIdentifiers(variableStatement.name),
        ...(variableStatement.declarations ?? []).flatMap((item) => bindingIdentifiers(item.name))
      ].map((identifier) => identifier.name);
    }
    default:
      return [];
  }
}

function directTopLevelDeclarationNames(statement: Statement): string[] {
  if ((statement as { declared?: boolean }).declared) {
    return [];
  }
  switch (statement.kind) {
    case NodeKind.ClassStatement:
    case NodeKind.AnnotationStatement:
    case NodeKind.InterfaceStatement:
    case NodeKind.EnumStatement:
    case NodeKind.TypeAliasStatement:
    case NodeKind.FunctionStatement:
      return [(statement as NamedTopLevelDeclaration).name.name];
    case NodeKind.VarStatement: {
      const variableStatement = statement as VarStatement;
      return [
        ...bindingIdentifiers(variableStatement.name),
        ...(variableStatement.declarations ?? []).flatMap((item) => bindingIdentifiers(item.name))
      ].map((identifier) => identifier.name);
    }
    default:
      return [];
  }
}

export function importableTopLevelDeclarationNames(statement: Statement, filePath: string): string[] {
  const explicitNames = topLevelDeclarationNames(statement);
  if (explicitNames.length > 0 || extname(filePath).toLowerCase() !== ".vx") {
    return explicitNames;
  }
  return directTopLevelDeclarationNames(statement);
}

export function findTopLevelDeclarationInProgram<T extends Statement>(
  ast: Program,
  name: string,
  predicate: TopLevelDeclarationPredicate<T>
): T | null {
  for (const statement of ast.body) {
    const directExtensionProperty = statement instanceof VarStatement
      ? statement as VarStatement
      : null;
    if (directExtensionProperty?.receiverType && predicate(directExtensionProperty) && topLevelDeclarationNames(directExtensionProperty).includes(name)) {
      return directExtensionProperty;
    }
    const directMatch = statement instanceof FunctionStatement
      ? statement as FunctionStatement
      : null;
    if (directMatch?.receiverType && predicate(directMatch) && topLevelDeclarationNames(directMatch).includes(name)) {
      return directMatch;
    }
    const declaration = unwrapExportedDeclaration(statement);
    if (declaration && predicate(declaration) && topLevelDeclarationNames(declaration).includes(name)) {
      return declaration;
    }
  }
  return null;
}

function findImportableTopLevelDeclarationInProgram<T extends Statement>(
  ast: Program,
  name: string,
  filePath: string,
  predicate: TopLevelDeclarationPredicate<T>
): T | null {
  for (const statement of ast.body) {
    const declaration = unwrapExportedDeclaration(statement) ?? statement;
    if (predicate(declaration) && importableTopLevelDeclarationNames(statement, filePath).includes(name)) {
      return declaration;
    }
  }
  return null;
}

interface ProjectExportSource {
  ast: Program;
  filePath: string;
  name: string;
  alias?: Identifier;
}

interface ProjectReexports {
  named: Map<string, { local: Identifier; exported: Identifier; from: StringLiteral | undefined }>;
  stars: string[];
}

// Reuse syntax only. Resolved paths and open document sessions belong to
// the request and must be looked up again after a workspace change.
const reexportsByProgram = new WeakMap<Program, ProjectReexports>();

export function projectReexports(ast: Program): ProjectReexports {
  const cached = reexportsByProgram.get(ast);
  if (cached) return cached;
  const named: ProjectReexports["named"] = new Map();
  const stars: string[] = [];
  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement) || statement.namespaceExport) continue;
    if (statement.exportAll && statement.from) stars.push(statement.from.value);
    for (const specifier of statement.specifiers ?? []) {
      if (!named.has(specifier.exported.name)) {
        named.set(specifier.exported.name, { local: specifier.local ?? specifier.exported, exported: specifier.exported, from: statement.from });
      }
    }
  }
  const index = { named, stars };
  reexportsByProgram.set(ast, index);
  return index;
}

// A direct or named export takes precedence over stars. Two stars are
// ambiguous unless they reach the same declaration.
export function projectExportResolver(context: ProjectContext & { dependencies?: Set<string> | undefined }) {
  const edges = new Map<string, Promise<{ ast: Program; filePath: string } | null>>();
  function target(path: string, from: string) {
    const key = path + "\0" + from;
    let pending = edges.get(key);
    if (!pending) {
      pending = resolveImportTargetFilePath(path, from, context).then(async filePath => {
        if (!filePath) return null;
        const session = await getProjectSessionForFilePath(filePath, context);
        return session?.ast ? { filePath, ast: session.ast } : null;
      });
      edges.set(key, pending);
    }
    return pending;
  }

  const direct = new Map<Program, Set<string>>();
  async function lookup(ast: Program, filePath: string, name: string, preserveAliases = false): Promise<ProjectExportSource | null> {
    const pending = [{ ast, filePath, name }];
    const visited = new Set<string>();
    let match: ProjectExportSource | null = null;
    while (pending.length) {
      const current = pending.pop()!;
      const key = current.filePath + "\0" + current.name;
      if (visited.has(key)) continue;
      visited.add(key);
      const { named, stars } = projectReexports(current.ast);
      const binding = named.get(current.name);
      // References belong to the nearest explicit public spelling. Definitions
      // and type information continue through it to the original declaration.
      let source: ProjectExportSource = current;
      if (binding && binding.from) {
        if (!preserveAliases || binding.local === binding.exported || !current.filePath.endsWith(".vx")) {
          const next = await target(current.filePath, binding.from.value);
          if (next) pending.push({ ...next, name: binding.local.name });
          continue;
        }
        source = { ...current, alias: binding.exported };
      } else if (binding) {
        source = { ...current, name: binding.local.name };
      } else {
        let names = direct.get(current.ast);
        if (!names) {
          names = new Set(current.ast.body.flatMap(item => importableTopLevelDeclarationNames(item, current.filePath)));
          direct.set(current.ast, names);
        }
        if (!names.has(current.name)) {
          if (current.name !== "default") {
            for (const from of stars) {
              const next = await target(current.filePath, from);
              if (next) pending.push({ ...next, name: current.name });
            }
          }
          continue;
        }
      }
      if (match && (source.filePath !== match.filePath || source.name !== match.name)) return null;
      match = source;
    }
    return match;
  }
  return lookup;
}

function findImportableTopLevelDeclarationInTypings<T extends Statement>(
  declarations: Array<{ statement: Statement; typingsPath: string }>,
  name: string,
  predicate: TopLevelDeclarationPredicate<T>
): ResolvedTopLevelDeclaration<T> | null {
  for (const entry of declarations) {
    const declaration = unwrapExportedDeclaration(entry.statement) ?? entry.statement;
    if (!predicate(declaration)) {
      continue;
    }
    if (!importableTopLevelDeclarationNames(entry.statement, entry.typingsPath).includes(name)) {
      continue;
    }
    return {
      declaration,
      filePath: entry.typingsPath
    };
  }
  return null;
}

async function runtimeDeclarationsForCurrentFile(currentFilePath: string | null): Promise<Array<{
  ast: Program;
  filePath: string;
}>> {
  const runtimeDeclarations = [{
    ast: getVexaScriptRuntimeProgram(),
    filePath: getVexaScriptRuntimeDeclarationFilePath()
  }, {
    ast: getEcmaScriptRuntimeProgram(),
    filePath: ""
  }];

  if (!currentFilePath) {
    return runtimeDeclarations;
  }

  const project = await loadProject(currentFilePath);
  const requested = new Set((project?.libs ?? []).map((lib) => lib.toLowerCase()));
  if (!requested.has("dom")) {
    return runtimeDeclarations;
  }

  runtimeDeclarations.push({
    ast: await ensureDomProgram(),
    filePath: getDomDeclarationFilePath()
  });
  return runtimeDeclarations;
}

function importSpecifierName(
  importStatement: ImportStatement,
  localName: string
): string | null {
  const matchingSpecifier = importStatement.specifiers.find((specifier) =>
    (specifier.local ?? specifier.imported).name === localName
  );
  return matchingSpecifier?.imported.name ?? null;
}

export async function resolveTopLevelDeclarationAcrossFiles<T extends Statement>(
  options: ResolveTopLevelDeclarationOptions<T>
): Promise<ResolvedTopLevelDeclaration<T> | null> {
  const local = findTopLevelDeclarationInProgram(options.ast, options.name, options.predicate);
  if (local) {
    return {
      declaration: local,
      filePath: options.currentFilePath ?? ""
    };
  }

  if (options.currentFilePath) {
    for (const statement of options.ast.body) {
      if (!(statement instanceof ImportStatement)) {
        continue;
      }
      const importStatement = statement as ImportStatement;
      const importedName = importSpecifierName(importStatement, options.name);
      if (!importedName) {
        continue;
      }
      const targetFilePath = await resolveImportTargetFilePath(
        options.currentFilePath,
        importStatement.from.value,
        options
      );
      if (targetFilePath) {
        const targetSession = await getProjectSessionForFilePath(targetFilePath, options);
        if (!targetSession?.ast) {
          continue;
        }
        const targetDeclaration = findImportableTopLevelDeclarationInProgram(
          targetSession.ast,
          importedName,
          targetFilePath,
          options.predicate
        );
        if (targetDeclaration) {
          return {
            declaration: targetDeclaration,
            filePath: targetFilePath
          };
        }
        const exports = projectReexports(targetSession.ast);
        if (exports.named.has(importedName) || exports.stars.length) {
          const source = await projectExportResolver(options)(targetSession.ast, targetFilePath, importedName);
          if (source) {
            const declaration = findImportableTopLevelDeclarationInProgram(source.ast, source.name, source.filePath, options.predicate);
            if (declaration) return { declaration, filePath: source.filePath };
          }
        }
      }

      if (importStatement.from.value.startsWith(".") || importStatement.from.value.startsWith("/")) {
        continue;
      }

      const typings = await getNodeModuleTypings(options.currentFilePath, importStatement.from.value, {
        vfs: options.vfs
      });
      if (!typings) {
        continue;
      }
      const targetDeclaration = findImportableTopLevelDeclarationInTypings(
        typings.declarationEntries,
        importedName,
        options.predicate
      );
      if (targetDeclaration) {
        return targetDeclaration;
      }
    }
  }

  // A package can supply the type of a callback parameter or return value
  // without a named import of that class. Keep its original declaration path.
  let externalClass = false;
  for (const statement of options.externalDeclarations ?? []) {
    const declaration = unwrapExportedDeclaration(statement);
    if (!(declaration instanceof ClassStatement) || declaration.name.name !== options.name) continue;
    externalClass = true;
    const origin = options.externalDeclarationLocations?.get(declaration)
      ?? options.externalDeclarationLocations?.get(statement);
    if (origin && options.predicate(declaration)) {
      return { declaration, filePath: origin.filePath };
    }
  }

  if (options.includeRuntime) {
    for (const runtime of await runtimeDeclarationsForCurrentFile(options.currentFilePath)) {
      const runtimeDeclaration = findTopLevelDeclarationInProgram(
        runtime.ast,
        options.name,
        options.predicate
      );
      if (runtimeDeclaration) {
        return {
          declaration: runtimeDeclaration,
          filePath: runtime.filePath
        };
      }
    }
  }

  // Unrelated workspace declarations cannot supply members for an in-scope
  // class or interface. In particular they cannot augment a package class.
  if (externalClass || options.name.startsWith("{") ||
      findTopLevelDeclarationInProgram(options.ast, options.name, isClassStatement) ||
      findTopLevelDeclarationInProgram(options.ast, options.name, isInterfaceStatement) ||
      options.externalDeclarations?.some(item => {
        const declaration = unwrapExportedDeclaration(item);
        return declaration instanceof InterfaceStatement && declaration.name.name === options.name;
      })) {
    return null;
  }

  for (const filePath of await scanProjectMyFiles(options.sourceRoots ?? [], options.vfs)) {
    const targetSession = await getProjectSessionForFilePath(filePath, options, options.name);
    if (!targetSession?.ast) continue;
    const declaration = findTopLevelDeclarationInProgram(targetSession.ast, options.name, options.predicate);
    if (declaration) return { declaration, filePath };
  }

  return null;
}
