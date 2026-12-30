import { dirname, resolve } from "../utils/path";
import { vfs, type Vfs, type VfsDirEntry } from "../vfs";
import type { ModuleResolutionOptions } from "./moduleResolution";
import { stripNodeBuiltinPrefix } from "./nodeBuiltins";

let declarationPaths = new WeakMap<Vfs, Map<string, string | null>>();

export function clearNodeModulesTypingsPathCache(): void {
  declarationPaths = new WeakMap();
}

async function resolvePackageDeclaration(pkgDir: string, vfs: Vfs, subpath: string | null): Promise<string | null> {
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
    for (const field of [pkg["types"], pkg["typings"]]) {
      if (typeof field !== "string" || !field) continue;
      const path = resolve(pkgDir, field);
      if (await vfs.fileExists(path)) return path;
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
      return [resolvedValue.replace(/\.mjs$/i, ".d.mts"), resolvedValue.replace(/\.mjs$/i, ".d.ts")];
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
  if (!exportsField) return null;
  const exportsRecord = exportsField as Record<string, unknown>;
  const exportKey = exportSubpath ? "./" + exportSubpath : ".";
  let exportValue = exportsRecord[exportKey];
  if (exportValue === undefined && !exportSubpath) exportValue = exportsField;
  let wildcardReplacement: string | undefined;
  if (exportValue === undefined && exportSubpath && typeof exportsField === "object") {
    let bestPrefix = -1;
    let bestSuffix = -1;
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
      if (prefix.length < bestPrefix || (prefix.length === bestPrefix && suffix.length <= bestSuffix)) {
        continue;
      }
      bestPrefix = prefix.length;
      bestSuffix = suffix.length;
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
    const declarationPath = await resolvePackageDeclaration(packageDir, vfs, subpath);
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
 * For the package root, use its exports, `types` or `typings` field, or `index.d.ts`. If the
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
  let nodeModulesTypingsPathCache = declarationPaths.get(activeVfs);
  if (!nodeModulesTypingsPathCache) {
    nodeModulesTypingsPathCache = new Map<string, string | null>();
    declarationPaths.set(activeVfs, nodeModulesTypingsPathCache);
  }
  const cacheKey = [dirname(importerFilePath), packageName, options.pnpmVirtualStore !== false].join("\0");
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
    const packageTypings = await resolvePackageDeclaration(pkgDir, activeVfs, exportSubpath);
    if (packageTypings) {
      nodeModulesTypingsPathCache.set(cacheKey, packageTypings);
      return packageTypings;
    }

    const typesPkgDir = resolve(nodeModulesDir, typesPackageNameFor(rootPackageName));
    const definitelyTypedTypings = await resolvePackageDeclaration(typesPkgDir, activeVfs, exportSubpath);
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
