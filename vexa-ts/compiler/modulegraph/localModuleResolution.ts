import { ExportStatement, ImportStatement } from "compiler/syntax/ast";
import { inlineTypeImports, moduleImportReferences } from "compiler/modulegraph/importedSymbols";
import type { Program } from "compiler/syntax/ast";

import { resolveDeclarationImport, resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import { importHasRuntimeBindings } from "../runtime/jsmodule/implicitExports";
import type { ParserOptions } from "compiler/syntax/parser";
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

type LocalModuleResolver = (importerFilePath: string, importPath: string, typeOnly?: boolean) => Promise<string | null>;

export function createLocalModuleResolver(
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>,
  baseUrl?: string
): LocalModuleResolver {
  const fileExistsCache = new Map<string, Promise<boolean>>();
  return async (importerFilePath, importPath, typeOnly: boolean = false) => {
    const relative = importPath.startsWith(".");
    const hasImportMapping = importPath in importMappings;
    if (!relative && !hasImportMapping && baseUrl === undefined) return null;
    const effectiveImportMappings = !relative && baseUrl !== undefined && !hasImportMapping
      ? { ...importMappings, [importPath]: resolve(baseUrl, importPath) }
      : importMappings;
    const findTarget = typeOnly ? resolveDeclarationImport : resolveImportTargetFilePath;
    const targetPath = await findTarget(importerFilePath, importPath, {
      vfs,
      importMappings: effectiveImportMappings,
      fileExistsCache
    });
    return targetPath && isBundledLocalModulePath(targetPath) ? targetPath : null;
  };
}

export async function localImportSpecifiers(
  ast: Program,
  importerFilePath: string,
  resolveModule: LocalModuleResolver,
  includeTypeReferences = false
): Promise<LocalImportDependency[]> {
  const statements = includeTypeReferences ? [...ast.body, ...inlineTypeImports(ast)] : ast.body;
  const imports = statements.filter((statement): statement is ImportStatement => statement instanceof ImportStatement);
  const targets = await Promise.all(imports.map(async (statement) => ({
    statement,
    targetPath: await resolveModule(importerFilePath, statement.from.value, includeTypeReferences && !importHasRuntimeBindings(statement))
  })));
  return targets.filter((target): target is LocalImportDependency => target.targetPath !== null);
}

export async function localReexportSpecifiers(
  ast: Program,
  importerFilePath: string,
  resolveModule: LocalModuleResolver
): Promise<Array<{ statement: ExportStatement; targetPath: string }>> {
  const reexports: Array<{ statement: ExportStatement; targetPath: string }> = [];
  for (const statement of ast.body) {
    if (!(statement instanceof ExportStatement) || !statement.from) continue;
    const targetPath = await resolveModule(importerFilePath, statement.from.value);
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
  resolveModule: LocalModuleResolver
): Promise<LocalDynamicImport[]> {
  const { dynamicSpecifiers } = moduleImportReferences(ast);
  const targets = await Promise.all(dynamicSpecifiers.map(async (specifier) => ({
    specifier,
    targetPath: await resolveModule(importerFilePath, specifier)
  })));
  return targets.filter((target): target is LocalDynamicImport => target.targetPath !== null);
}
