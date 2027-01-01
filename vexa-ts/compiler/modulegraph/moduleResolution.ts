import { resolveTextModuleImportPath, textModuleSourceSpecifier } from "../runtime/textModuleImports";
import { hasRecognizedModuleFileExtension, LANGUAGE_FILE_EXTENSION } from "../language";
import { dirname, isAbsolutePath, resolve } from "../utils/path";
import { vfs, type Vfs } from "../vfs";
import { isNodeBuiltin } from "./nodeBuiltins";
import { resolveRelativeDtsPath } from "./dtsModuleGraph";

export function candidateImportTargetFilePaths(
  importerFilePath: string,
  importPath: string
): string[] {
  const baseDir = dirname(importerFilePath);
  const direct = resolve(baseDir, importPath);
  return hasRecognizedModuleFileExtension(direct)
    ? [direct]
    : [`${direct}${LANGUAGE_FILE_EXTENSION}`, `${direct}.ts`, `${direct}.tsx`, `${direct}.json`, `${direct}.txt`, direct];
}

/**
 * Resolve an import path (as written in an `import ... from "<path>"` statement)
 * relative to the importing file, returning the absolute path to the target
 * module or `null` when it cannot be located.
 *
 * Resolution order:
 *  1. The path with a `${LANGUAGE_FILE_EXTENSION}` extension appended, when the import omits an
 *     explicit extension.
 *  2. The same path with a `.ts` or `.tsx` extension appended, so VexaScript files can import
 *     colocated TypeScript runtime modules without spelling the extension.
 *  3. The same path with a `.json` or `.txt` extension appended for local
 *     data/text asset imports.
 *  4. The direct extensionless path as a fallback. Source siblings take priority
 *     so extensionless executables do not shadow their `.vx` or `.ts` entrypoints.
 *
 * This is the shared resolver used by the semantic project index and the LSP
 * cross-file features so they all agree on how local module paths map to files,
 * including unsaved editor documents that are not yet readable through a VFS.
 */
export interface ModuleResolutionSessionLike {
  ast?: unknown | null;
}

type GetSessionForFilePath = (
  filePath: string
) => ModuleResolutionSessionLike | null | Promise<ModuleResolutionSessionLike | null>;

export interface ModuleResolutionOptions {
  vfs?: Vfs | undefined;
  importMappings?: Readonly<Record<string, string>> | undefined;
  getSessionForFilePath?: GetSessionForFilePath | undefined;
  baseUrl?: string | undefined;
  fileExistsCache?: Map<string, Promise<boolean>>;
  dependencies?: Set<string> | undefined;
  pnpmVirtualStore?: boolean | undefined;
}

async function hasImportTarget(
  candidate: string,
  vfs: Vfs,
  options: ModuleResolutionOptions
): Promise<boolean> {
  // A missing file can appear in the editor while resolution is in flight.
  // Track every consulted path, including earlier extensionless candidates.
  options.dependencies?.add(candidate);
  let exists = options.fileExistsCache?.get(candidate);
  if (!exists) {
    exists = vfs.fileExists(candidate);
    options.fileExistsCache?.set(candidate, exists);
  }
  if (await exists) {
    return true;
  }

  if (!options.getSessionForFilePath) {
    return false;
  }

  const session = await Promise.resolve(options.getSessionForFilePath(candidate)) as ModuleResolutionSessionLike | null;
  return session?.ast != null;
}

export async function resolveImportTargetFilePath(
  importerFilePath: string,
  importPath: string,
  options: ModuleResolutionOptions = {}
): Promise<string | null> {
  const activeVfs = options.vfs ?? vfs();
  const mapped = options.importMappings?.[importPath];
  const local = importPath.startsWith("./") || importPath.startsWith("../") || isAbsolutePath(importPath);
  // A package import must not accidentally pick up a sibling source file.
  // Local aliases and baseUrl share the same extension order as relative imports.
  let target = importPath;
  if (typeof mapped === "string" && mapped) {
    target = resolve(mapped);
  } else if (!local) {
    if (!options.baseUrl || isNodeBuiltin(importPath)) return null;
    target = resolve(options.baseUrl, importPath);
  }
  for (const candidate of candidateImportTargetFilePaths(importerFilePath, target)) {
    if (await hasImportTarget(candidate, activeVfs, options)) {
      return candidate;
    }
  }
  return null;
}

// A text view has an exact source path, even when it points at executable code.
export async function resolveDeclarationImport(
  importerFilePath: string,
  specifier: string,
  options: ModuleResolutionOptions
): Promise<string | null> {
  if (textModuleSourceSpecifier(specifier) === null) {
    const source = await resolveImportTargetFilePath(importerFilePath, specifier, options);
    if (source || !specifier.startsWith(".")) return source;
    return resolveRelativeDtsPath(importerFilePath, specifier, options);
  }
  const path = await resolveTextModuleImportPath(
    importerFilePath, specifier, options.vfs ?? vfs(), options.importMappings, options.baseUrl
  );
  if (path) options.dependencies?.add(path);
  return path;
}
