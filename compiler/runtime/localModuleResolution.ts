import { CallExpression, ExportStatement, Identifier, ImportStatement, StringLiteral } from "compiler/ast/ast";
import { walkAst } from "compiler/ast/traversal";
import { inlineTypeImports } from "compiler/importedSymbols";
import type { Program } from "compiler/ast/ast";

import { resolveImportTargetFilePath } from "compiler/moduleResolution";
import type { ParserOptions } from "compiler/parser/parser";
import { extname, resolve } from "compiler/utils/path";
import type { Vfs } from "compiler/vfs";

export interface LocalImportDependency {
  statement: ImportStatement;
  targetPath: string;
}

export function isBundledLocalModulePath(filePath: string): boolean {
  const extension = extname(filePath).toLowerCase();
  return extension === ".vx" || extension === ".ts" || extension === ".tsx";
}

export function parserOptionsForModulePath(filePath: string): ParserOptions {
  const extension = extname(filePath).toLowerCase();
  if (extension === ".ts") return { language: "typescript" };
  if (extension === ".tsx") return { language: "typescript", jsx: true };
  return {};
}

async function resolveLocalModulePath(
  importerFilePath: string,
  importPath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  baseUrl?: string,
  includeAssets = false
): Promise<string | null> {
  const baseUrlTarget: string | undefined = baseUrl !== undefined && !importPath.startsWith(".")
    ? resolve(baseUrl, importPath)
    : undefined;
  const hasImportMapping = importPath in importMappings;
  if (!importPath.startsWith(".") && !hasImportMapping && baseUrlTarget === undefined) {
    return null;
  }
  const effectiveImportMappings = baseUrlTarget !== undefined && !hasImportMapping
    ? { ...importMappings, [importPath]: baseUrlTarget }
    : importMappings;
  const targetPath = await resolveImportTargetFilePath(importerFilePath, importPath, {
    vfs,
    importMappings: effectiveImportMappings
  });
  return targetPath && (isBundledLocalModulePath(targetPath) || (includeAssets && extname(targetPath).toLowerCase() === ".json"))
    ? targetPath
    : null;
}

export async function localImportSpecifiers(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  baseUrl?: string,
  includeTypeReferences = false
): Promise<LocalImportDependency[]> {
  const imports: LocalImportDependency[] = [];
  const statements = includeTypeReferences ? [...ast.body, ...inlineTypeImports(ast)] : ast.body;
  for (const statement of statements) {
    if (!(statement instanceof ImportStatement)) continue;
    const importStatement = statement as ImportStatement;
    const targetPath = await resolveLocalModulePath(
      importerFilePath,
      importStatement.from.value,
      vfs,
      importMappings,
      baseUrl
    );
    if (targetPath) imports.push({ statement: importStatement, targetPath });
  }
  return imports;
}

export async function localReexportSpecifiers(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  baseUrl?: string
): Promise<Array<{ statement: ExportStatement; targetPath: string }>> {
  const reexports: Array<{ statement: ExportStatement; targetPath: string }> = [];
  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement) || !statement.from) continue;
    const targetPath = await resolveLocalModulePath(importerFilePath, statement.from.value, vfs, importMappings, baseUrl);
    if (targetPath) reexports.push({ statement, targetPath });
  }
  return reexports;
}

export interface LocalDynamicImport {
  specifier: string;
  targetPath: string;
}

export async function localDynamicImportSpecifiers(
  ast: Program,
  importerFilePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  baseUrl?: string
): Promise<LocalDynamicImport[]> {
  const specifiers = new Set<string>();
  walkAst(ast, (node) => {
    if (!(node instanceof CallExpression) || !(node.callee instanceof Identifier)
      || node.callee.name !== "import" || node.args.length !== 1) {
      return;
    }
    const argument = node.args[0];
    if (argument instanceof StringLiteral) {
      specifiers.add(argument.value);
    }
  });
  const targets = await Promise.all([...specifiers].map(async (specifier) => ({
    specifier,
    targetPath: await resolveLocalModulePath(importerFilePath, specifier, vfs, importMappings, baseUrl)
  })));
  return targets.filter((target): target is LocalDynamicImport => target.targetPath !== null);
}
