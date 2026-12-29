/**
 * Shared, package-independent `.d.ts` declaration-graph primitives. These work
 * from any entry file + VFS and are meant to be reused by every loader that
 * follows a `.d.ts` graph — the node_modules typings loader
 * (`nodeModulesTypings.ts`) and the ambient/runtime types loader
 * (`ambientTypesLoader.ts`) — so the loaders do not drift apart.
 *
 * This is the module the `generalize-dts-declaration-loading` task grows the
 * general loader into; see `docs/tasks/generalize-dts-declaration-loading.md`.
 */
import type { Program } from "compiler/syntax/ast";
import { parseSource } from "compiler/parse";
import type { ModuleResolutionOptions } from "compiler/modulegraph/moduleResolution";
import { dirname, extname, resolve } from "compiler/utils/path";
import { vfs, type Vfs, type VfsStat } from "compiler/vfs";

export interface DtsModuleOptions extends ModuleResolutionOptions {
  // Confine failed probes to a single traversal. A later graph may have new files.
  fileStats?: Map<string, Promise<VfsStat>>;
}

interface DtsFile {
  ast: Program | null;
  references: string[];
}

interface CacheEntry {
  mtimeMs: number;
  result: Promise<DtsFile>;
}

let files = new WeakMap<Vfs, Map<string, CacheEntry>>();

export function clearDtsModuleGraphCache(): void {
  files = new WeakMap();
}

function declarationStat(path: string, options: DtsModuleOptions): Promise<VfsStat> {
  const cached = options.fileStats?.get(path);
  if (cached) return cached;
  const pending = (options.vfs ?? vfs()).stat(path);
  options.fileStats?.set(path, pending);
  return pending;
}

/** References and declarations must come from the same source revision. */
export async function loadDtsFile(filePath: string, options: DtsModuleOptions = {}): Promise<DtsFile> {
  const activeVfs = options.vfs ?? vfs();
  let cache = files.get(activeVfs);
  if (!cache) {
    cache = new Map<string, CacheEntry>();
    files.set(activeVfs, cache);
  }
  const stat = await declarationStat(filePath, options);
  const mtimeMs = stat?.mtimeMs ?? -1;
  const cached = cache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached.result;
  const result = activeVfs.readFile(filePath).then((source): DtsFile => {
    if (source === null) return { ast: null, references: [] };
    return {
      ast: parseSource(source, { language: "typescript" }).ast ?? null,
      references: extractTripleSlashReferencePaths(source)
    };
  });
  cache.set(filePath, { mtimeMs, result });
  try {
    return await result;
  } catch (error) {
    if (cache.get(filePath)?.result === result) cache.delete(filePath);
    throw error;
  }
}

/**
 * Resolves a relative module specifier against an importing `.d.ts` file to a
 * concrete declaration file, trying declaration siblings of JS files, explicit
 * extensions, and `index.d.ts`/`index.ts` directory entries. Returns null for
 * non-relative specifiers (those are a resolution-policy concern, e.g. the
 * node_modules adapter).
 */
export async function resolveRelativeDtsPath(
  importerFilePath: string,
  specifier: string,
  options: DtsModuleOptions = {}
): Promise<string | null> {
  if (!specifier.startsWith(".")) {
    return null;
  }
  const activeVfs = options.vfs ?? vfs();
  const basePath = resolve(dirname(importerFilePath), specifier);
  const baseExt = extname(basePath);
  const sourceBase = baseExt ? basePath.slice(0, -baseExt.length) : basePath;
  const declarationSiblingCandidates = baseExt === ".cjs"
    ? [`${sourceBase}.d.cts`, `${sourceBase}.cts`, `${sourceBase}.d.ts`, `${sourceBase}.ts`]
    : baseExt === ".mjs"
      ? [`${sourceBase}.d.mts`, `${sourceBase}.mts`, `${sourceBase}.d.ts`, `${sourceBase}.ts`]
      : [".js", ".jsx"].includes(baseExt)
        ? [`${sourceBase}.d.ts`, `${sourceBase}.ts`]
        : [];
  const importerDeclarationExtension = importerFilePath.endsWith(".d.cts")
    ? ".d.cts"
    : importerFilePath.endsWith(".d.mts")
      ? ".d.mts"
      : ".d.ts";
  const appendExtension = declarationSiblingCandidates.length === 0 && ![".ts", ".tsx", ".mts", ".cts"].includes(baseExt);
  const candidates = [
    ...declarationSiblingCandidates,
    basePath,
    appendExtension ? `${basePath}${importerDeclarationExtension}` : "",
    appendExtension && importerDeclarationExtension !== ".d.ts" ? `${basePath}.d.ts` : "",
    appendExtension ? `${basePath}.ts` : "",
    resolve(basePath, `index${importerDeclarationExtension}`),
    importerDeclarationExtension !== ".d.ts" ? resolve(basePath, "index.d.ts") : "",
    resolve(basePath, "index.ts")
  ].filter(Boolean);

  for (const candidate of candidates) {
    const stat = await declarationStat(candidate, options).catch(() => null);
    if (!stat || stat.isDirectory) {
      continue;
    }
    if (stat.isFile || await activeVfs.fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Extracts the targets of `/// <reference path="..."/>` directives from a
 * `.d.ts` source. Tolerates single or double quotes and leading whitespace and
 * does not require the closing `/>`, so every loader follows references
 * identically. Results are de-duplicated and trimmed, in source order.
 */
export function extractTripleSlashReferencePaths(source: string): string[] {
  const referencePattern = /^\s*\/\/\/\s*<reference\s+path=["']([^"']+)["']/gm;
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const match of source.matchAll(referencePattern)) {
    const path = match[1]?.trim();
    if (path && !seen.has(path)) {
      seen.add(path);
      paths.push(path);
    }
  }
  return paths;
}
