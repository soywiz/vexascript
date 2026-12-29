import { hasRecognizedModuleFileExtension, LANGUAGE_FILE_EXTENSION } from "../language";
import { dirname, isAbsolutePath, resolve } from "../utils/path";
import { vfs, type Vfs, type VfsDirEntry } from "../vfs";
import nodeBuiltins from "./node-builtins.json";

const nodeBuiltinBareNames = new Set(nodeBuiltins.bare);
const nodeBuiltinPrefixedNames = new Set(nodeBuiltins.prefixOnly);

export function isNodeBuiltin(specifier: string): boolean {
  return nodeBuiltinBareNames.has(stripNodeBuiltinPrefix(specifier)) || nodeBuiltinPrefixedNames.has(specifier);
}

/** Returns the specifier without the Node builtin `node:` prefix (no-op otherwise). */
export function stripNodeBuiltinPrefix(specifier: string): string {
  return specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
}

/**
 * The module-name candidates to try when resolving a Node builtin specifier
 * against ambient module declarations, since `@types/node` may register either
 * the prefixed (`node:path`) or bare (`path`) name.
 *
 * - For a `node:`-prefixed specifier: `[specifier, baseName]`.
 * - Otherwise: `[specifier]`, plus the `node:`-prefixed form when `bidirectional`
 *   is set (used where the bare name might only be registered under `node:`).
 */
export function nodeBuiltinSpecifierCandidates(
  specifier: string,
  options: { bidirectional?: boolean } = {}
): string[] {
  if (specifier.startsWith("node:")) {
    return [specifier, specifier.slice("node:".length)];
  }
  return options.bidirectional ? [specifier, `node:${specifier}`] : [specifier];
}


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

const nodeModulesTypingsPathCache = new Map<string, string | null>();

export function clearNodeModulesTypingsPathCache(): void {
  nodeModulesTypingsPathCache.clear();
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

async function declarationPathInPackage(pkgDir: string, vfs: Vfs, subpath: string | null): Promise<string | null> {
  const pkgJsonPath = resolve(pkgDir, "package.json");
  if (!(await vfs.fileExists(pkgJsonPath))) {
    return null;
  }

  try {
    const pkgText = await vfs.readFile(pkgJsonPath);
    if (pkgText === null) {
      return null;
    }
    const pkg = JSON.parse(pkgText) as Record<string, unknown>;
    const exportsTypingsPath = await declarationPathFromExports(pkgDir, pkg, subpath, vfs);
    if (exportsTypingsPath) {
      return exportsTypingsPath;
    }
    if (subpath) {
      const stem = subpath.replace(/\.(d\.)?(js|mjs|cjs|ts|mts|cts)$/i, "");
      const candidates = [
        ...declarationExportTargets(subpath),
        stem + ".d.ts",
        stem + ".d.mts",
        stem + ".d.cts",
        subpath + "/index.d.ts"
      ];
      for (const target of new Set(candidates)) {
        const declaration = resolve(pkgDir, target);
        if (await vfs.fileExists(declaration)) {
          return declaration;
        }
      }
      return null;
    }
    const typingsField = (pkg["typings"] ?? pkg["types"]) as string | undefined;
    if (typingsField) {
      const typingsPath = resolve(pkgDir, typingsField);
      if (await vfs.fileExists(typingsPath)) {
        return typingsPath;
      }
    }
    const indexDts = resolve(pkgDir, "index.d.ts");
    if (await vfs.fileExists(indexDts)) {
      return indexDts;
    }
  } catch {
    // malformed package.json
  }

  return null;
}

function declarationExportTargets(value: unknown, wildcardReplacement?: string): string[] {
  if (typeof value === "string") {
    const resolvedValue = wildcardReplacement === undefined
      ? value
      : value.split("*").join(wildcardReplacement);
    if (/\.(d\.(ts|mts|cts))$/i.test(resolvedValue)) {
      return [resolvedValue];
    }
    if (/\.mjs$/i.test(resolvedValue)) {
      return [resolvedValue.replace(/\.mjs$/i, ".d.mts")];
    }
    if (/\.cjs$/i.test(resolvedValue)) {
      return [
        resolvedValue.replace(/\.cjs$/i, ".d.cts"),
        resolvedValue.replace(/\.cjs$/i, ".d.ts")
      ];
    }
    if (/\.js$/i.test(resolvedValue)) {
      return [resolvedValue.replace(/\.js$/i, ".d.ts")];
    }
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => declarationExportTargets(entry, wildcardReplacement));
  }
  if (!value || typeof value !== "object") {
    return [];
  }
  const record = value as Record<string, unknown>;
  const targets = declarationExportTargets(record["types"], wildcardReplacement);
  for (const key of ["import", "default", "require", "browser", "node"]) {
    targets.push(...declarationExportTargets(record[key], wildcardReplacement));
  }
  return [...new Set(targets)];
}

async function declarationPathFromExports(
  pkgDir: string,
  pkg: Record<string, unknown>,
  exportSubpath: string | null,
  vfs: Vfs
): Promise<string | null> {
  const exportsField = pkg["exports"];
  if (!exportsField || typeof exportsField !== "object" || Array.isArray(exportsField)) {
    return null;
  }
  const exportsRecord = exportsField as Record<string, unknown>;
  const exportKey = exportSubpath ? `./${exportSubpath}` : ".";
  let exportValue = exportsRecord[exportKey];
  let wildcardReplacement: string | undefined;
  if (exportValue === undefined && exportSubpath) {
    let bestMatchScore = -1;
    for (const [candidateKey, candidateValue] of Object.entries(exportsRecord)) {
      const wildcardIndex = candidateKey.indexOf("*");
      if (wildcardIndex < 0) {
        continue;
      }
      const prefix = candidateKey.slice(0, wildcardIndex);
      const suffix = candidateKey.slice(wildcardIndex + 1);
      if (
        !exportKey.startsWith(prefix)
        || !exportKey.endsWith(suffix)
        || exportKey.length < prefix.length + suffix.length
      ) {
        continue;
      }
      const matchScore = prefix.length + suffix.length;
      if (matchScore <= bestMatchScore) {
        continue;
      }
      bestMatchScore = matchScore;
      exportValue = candidateValue;
      wildcardReplacement = exportKey.slice(prefix.length, exportKey.length - suffix.length);
    }
  }
  for (const exportTarget of declarationExportTargets(exportValue, wildcardReplacement)) {
    const typingsPath = resolve(pkgDir, exportTarget);
    if (await vfs.fileExists(typingsPath)) {
      return typingsPath;
    }
  }
  return null;
}

async function declarationPathInPnpmVirtualStore(nodeModulesDir: string, packageName: string, vfs: Vfs, subpath: string | null): Promise<string | null> {
  const storeDir = resolve(nodeModulesDir, ".pnpm");
  let entries: VfsDirEntry[];
  try {
    entries = await vfs.readDir(storeDir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory) {
      continue;
    }
    const packageDir = resolve(storeDir, entry.name, "node_modules", packageName);
    const declarationPath = await declarationPathInPackage(packageDir, vfs, subpath);
    if (declarationPath) {
      return declarationPath;
    }
  }
  return null;
}

function typesPackageNameFor(packageName: string): string {
  if (packageName.startsWith("@")) {
    const [scope, name] = packageName.slice(1).split("/");
    return name ? `@types/${scope}__${name}` : `@types/${scope}`;
  }
  return `@types/${packageName}`;
}

/**
 * Given a bare specifier (package name, e.g. `"moment"`) and the path of the
 * importing file, walk up the directory tree looking for a `node_modules/<pkg>`
 * folder. Resolve a subpath through package exports or its declaration sibling.
 * For the package root, use its exports, `typings` or `types` field, or `index.d.ts`. If the
 * runtime package does not ship declarations, fall back to the matching
 * DefinitelyTyped package under `node_modules/@types`.
 *
 * Returns `null` when the package or its declaration file cannot be located.
 */
export async function resolveNodeModulesTypingsPath(
  importerFilePath: string,
  packageName: string,
  options: ModuleResolutionOptions = {}
): Promise<string | null> {
  const activeVfs = options.vfs ?? vfs();
  if (packageName.startsWith(".") || packageName.startsWith("/")) {
    return null;
  }
  const cacheKey = `${dirname(importerFilePath)}\0${packageName}`;
  const cached = nodeModulesTypingsPathCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const normalizedPackageName = stripNodeBuiltinPrefix(packageName);
  const packagePathParts = normalizedPackageName.startsWith("@")
    ? normalizedPackageName.split("/").slice(0, 2)
    : normalizedPackageName.split("/").slice(0, 1);
  const rootPackageName: string = packagePathParts.join("/");
  const rawExportSubpath: string = normalizedPackageName.slice(rootPackageName.length).replace(/^\/+/, "");
  const exportSubpath: string | null = rawExportSubpath.length > 0 ? rawExportSubpath : null;
  let dir = dirname(importerFilePath);
  while (true) {
    const nodeModulesDir = resolve(dir, "node_modules");
    const pkgDir = resolve(nodeModulesDir, rootPackageName);
    const packageTypings = await declarationPathInPackage(pkgDir, activeVfs, exportSubpath);
    if (packageTypings) {
      nodeModulesTypingsPathCache.set(cacheKey, packageTypings);
      return packageTypings;
    }

    const typesPkgDir = resolve(nodeModulesDir, typesPackageNameFor(rootPackageName));
    const definitelyTypedTypings = await declarationPathInPackage(typesPkgDir, activeVfs, exportSubpath);
    if (definitelyTypedTypings) {
      nodeModulesTypingsPathCache.set(cacheKey, definitelyTypedTypings);
      return definitelyTypedTypings;
    }
    if (options.pnpmVirtualStore !== false) {
      const pnpmPackageTypings = await declarationPathInPnpmVirtualStore(nodeModulesDir, rootPackageName, activeVfs, exportSubpath);
      if (pnpmPackageTypings) {
        nodeModulesTypingsPathCache.set(cacheKey, pnpmPackageTypings);
        return pnpmPackageTypings;
      }
      const pnpmTypesTypings = await declarationPathInPnpmVirtualStore(
        nodeModulesDir,
        typesPackageNameFor(rootPackageName),
        activeVfs,
        exportSubpath
      );
      if (pnpmTypesTypings) {
        nodeModulesTypingsPathCache.set(cacheKey, pnpmTypesTypings);
        return pnpmTypesTypings;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  nodeModulesTypingsPathCache.set(cacheKey, null);
  return null;
}
