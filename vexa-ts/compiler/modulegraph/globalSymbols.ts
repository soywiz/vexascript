import type { Program, Statement } from "compiler/syntax/ast";

import { parseSource } from "compiler/parse";
import { vfs, type Vfs } from "compiler/vfs";
import { resolve } from "compiler/utils/path";
import { collectImplicitVexaExportPlan } from "../runtime/jsmodule/implicitExports";
import { isBundledLocalModulePath, parserOptionsForModulePath } from "./localModuleResolution";

export async function collectGlobalSymbolFiles(paths: readonly string[], activeVfs: Vfs): Promise<string[]> {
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

export function collectGlobalSymbolDeclarations(programs: readonly (Program | null)[]): Statement[] {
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

export function ambientDeclarationsForGlobalFile(
  file: Program | null,
  ambient: readonly Statement[],
  globals: readonly Statement[]
): Statement[] {
  const local = new Set(file?.body);
  return [...ambient, ...globals.filter((declaration) => !local.has(declaration))];
}

export function globalThisAssignments(ast: Program | null, filePath: string): string {
  const plan = collectImplicitVexaExportPlan(ast, filePath);
  return plan.commonJsLines
    .map((line) => line.replace(/^exports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(.+);$/, "globalThis.$1 = $2;"))
    .filter((line) => line.startsWith("globalThis."))
    .join("\n");
}
