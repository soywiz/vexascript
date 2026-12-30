import { ClassStatement, ExportStatement, FunctionStatement, ImportStatement, NamespaceStatement, VarStatement } from "compiler/syntax/ast";
import type { Program, Statement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { parseFunctionTypeAnnotation, substituteTypeNameText } from "compiler/analysis/typeNames";
import { getNodeModuleTypings, getNodeModuleTypingsForImportNames } from "compiler/modulegraph/packageTypes";
import { CompletionItemKind, matchesCompletionPrefix, type CompletionRequestOptions } from "./completionModel";
import type { CompletionItem } from "vscode-languageserver/node.js";

// Only use a namespace re-export from the package that supplied this binding.
// The same name can be in scope as a type or in a different dependency.
export async function findPackageNamespaceReexport(
  importerFilePath: string,
  packageName: string,
  importedName: string,
  options: CompletionRequestOptions
): Promise<NamespaceStatement | null> {
  const typings = await getNodeModuleTypingsForImportNames(
    importerFilePath, packageName, new Set([importedName]), { vfs: options.vfs }
  );
  if (!typings) return null;
  for (const entry of typings.declarationEntries) {
    if (!entry.namespaceEntries || !entry.reexportedFrom?.includes(typings.typingsPath)) continue;
    if (!(entry.statement instanceof ExportStatement)) continue;
    const declaration = (entry.statement as ExportStatement).declaration;
    if (declaration instanceof NamespaceStatement && (declaration as NamespaceStatement).names?.[0]?.name === importedName) {
      return declaration as NamespaceStatement;
    }
  }
  return null;
}

export async function findNodeModuleNamespaceForTypeName(
  ast: Program,
  typeName: string,
  importerFilePath: string,
  options: CompletionRequestOptions
): Promise<NamespaceStatement | null> {
  for (const statement of ast.body) {
    if (!(statement instanceof ImportStatement)) continue;
    const importStatement = statement as ImportStatement;
    if (importStatement.from.value.startsWith(".")) continue;
    const typings = await getNodeModuleTypings(importerFilePath, importStatement.from.value, { vfs: options.vfs });
    if (!typings || typings.defaultExportName !== typeName) continue;
    for (const decl of typings.declarations) {
      const candidate =
        decl instanceof ExportStatement
          ? (decl as { declaration?: Statement }).declaration ?? decl
          : decl;
      if (
        candidate instanceof NamespaceStatement &&
        (candidate as NamespaceStatement).names?.[0]?.name === typeName
      ) {
        return candidate as NamespaceStatement;
      }
    }
  }
  return null;
}

export function findNamespaceByPath(ast: Program, path: string[]): NamespaceStatement | null {
  let statements: Statement[] = ast.body;
  let found: NamespaceStatement | null = null;
  for (const segment of path) {
    found = null;
    for (const statement of statements) {
      const candidate = statement instanceof ExportStatement ? (statement as ExportStatement).declaration : statement;
      if (candidate instanceof NamespaceStatement && (candidate as NamespaceStatement).names?.[0]?.name === segment) {
        found = candidate as NamespaceStatement;
        break;
      }
    }
    if (!found) return null;
    statements = found.body.body;
  }
  return found;
}

export function buildNamespaceMemberCompletionItems(namespaceStatement: NamespaceStatement, prefix: string): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const push = (label: string, kind: CompletionItemKind, detail: string): void => {
    if (!matchesCompletionPrefix(label, prefix) || seen.has(label)) return;
    seen.add(label);
    items.push({ label, kind, detail });
  };
  for (const statement of namespaceStatement.body.body) {
    if (!(statement instanceof ExportStatement)) continue;
    const exported = statement as ExportStatement;
    if (exported.typeOnly) continue;
    const declaration = exported.declaration;
    if (declaration instanceof VarStatement) {
      const variable = declaration as VarStatement;
      for (const item of variable.declarations ?? [variable]) {
        const type = variable.declared ? item.typeAnnotation?.name : undefined;
        // Canonicalize empty object types without touching quoted literal types.
        const annotation = type?.includes("{  }") ? substituteTypeNameText(type, new Map()) : type;
        const callable = annotation && (/^\{\s*[<(]/.test(annotation) || parseFunctionTypeAnnotation(annotation));
        const detail = annotation ? `Namespace variable: ${annotation}` : "Namespace variable";
        for (const binding of bindingIdentifiers(item.name)) {
          push(binding.name, callable ? CompletionItemKind.Function : CompletionItemKind.Variable, detail);
        }
      }
    } else if (declaration instanceof FunctionStatement) {
      push((declaration as FunctionStatement).name.name, CompletionItemKind.Function, "Namespace function");
    } else if (declaration instanceof ClassStatement) {
      push((declaration as ClassStatement).name.name, CompletionItemKind.Class, "Namespace class");
    } else if (declaration instanceof NamespaceStatement) {
      const name = (declaration as NamespaceStatement).names?.[0]?.name;
      if (name) push(name, CompletionItemKind.Module, "Namespace");
    }
    for (const specifier of exported.specifiers ?? []) {
      if (!specifier.typeOnly) push(specifier.exported.name, CompletionItemKind.Variable, "Namespace export");
    }
  }
  return items;
}
