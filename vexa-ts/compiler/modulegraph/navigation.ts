import { ClassStatement, ExportStatement, FunctionStatement, InterfaceStatement, NodeKind, VarStatement } from "compiler/syntax/ast";
import type { AnnotationStatement, EnumStatement, Identifier, NamespaceStatement, Program, StringLiteral, Statement, TypeAliasStatement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { unwrapExportedDeclaration } from "compiler/syntax/traversal";
import { extname } from "compiler/utils/path";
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

export function isClassStatement(statement: Statement): statement is ClassStatement {
  return statement instanceof ClassStatement;
}

export function isInterfaceStatement(statement: Statement): statement is InterfaceStatement {
  return statement instanceof InterfaceStatement;
}

export function topLevelDeclarationNames(statement: Statement): string[] {
  if (statement.filePrivate) return [];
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
  return declaration ? directTopLevelDeclarationNames(declaration) : [];
}

export function directTopLevelDeclarationNames(declaration: Statement): string[] {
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
    case NodeKind.NamespaceStatement:
      return (declaration as NamespaceStatement).names?.slice(0, 1).map(id => id.name) ?? [];
    default:
      return [];
  }
}

export function importableTopLevelDeclarationNames(statement: Statement, filePath: string): string[] {
  if (statement.filePrivate) return [];
  const explicitNames = topLevelDeclarationNames(statement);
  if (explicitNames.length > 0 || extname(filePath).toLowerCase() !== ".vx") {
    return explicitNames;
  }
  return (statement as { declared?: boolean }).declared ? [] : directTopLevelDeclarationNames(statement);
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

export function findImportableTopLevelDeclarationInProgram<T extends Statement>(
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

export interface ProjectExportSource {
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
const reexportsByBody = new WeakMap<readonly Statement[], ProjectReexports>();

export function projectReexports(ast: Program): ProjectReexports {
  return declarationReexports(ast.body);
}

export function declarationReexports(statements: readonly Statement[]): ProjectReexports {
  const cached = reexportsByBody.get(statements);
  if (cached) return cached;
  const named: ProjectReexports["named"] = new Map();
  const stars: string[] = [];
  for (const statement of statements) {
    if (!(statement instanceof ExportStatement) || statement.namespaceExport) continue;
    if (statement.exportAll && statement.from) stars.push(statement.from.value);
    for (const specifier of statement.specifiers ?? []) {
      if (!named.has(specifier.exported.name)) {
        named.set(specifier.exported.name, { local: specifier.local ?? specifier.exported, exported: specifier.exported, from: statement.from });
      }
    }
  }
  const index = { named, stars };
  reexportsByBody.set(statements, index);
  return index;
}
