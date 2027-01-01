import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { type TranspileTarget } from "../compiler/runtime/transpile";
import { LANGUAGE_FILE_EXTENSION, replaceLanguageExtension } from "../compiler/language";
import { loadProject } from "../compiler/project/project";
import { basename, dirname, extname, resolve } from "../compiler/utils/path";
import { createBundledModuleArtifacts } from "./cliShared";
import { ensureRuntimeDependencies } from "./deps";
import { JsxOptions, printDiagnostics, writeJavaScript } from "./compile";

class CopyDirectoryOptions {
  constructor(public bundleFileName?: string) {}
}

function buildOutputFileName(bundleInput: string): string {
  return replaceLanguageExtension(basename(bundleInput), ".js");
}

function replaceBuildEntrypoint(html: string, bundleFileName: string): string {
  return html.split("%VEXA_ENTRYPOINT%").join(bundleFileName);
}

function isWithinDirectory(rootDir: string, targetPath: string): boolean {
  return targetPath === rootDir || targetPath.startsWith(`${rootDir}/`);
}

function shouldSkipRootEntry(outputDir: string, entryPath: string): boolean {
  if (entryPath === outputDir || entryPath.startsWith(`${outputDir}/`)) {
    return true;
  }
  const name = basename(entryPath);
  if (name === "node_modules" || name === ".git" || name === "vexascript.json" || name === "tsconfig.json") {
    return true;
  }
  const extension = extname(entryPath).toLowerCase();
  return extension === LANGUAGE_FILE_EXTENSION || extension === ".ts" || extension === ".tsx";
}

async function copyBuildRootStaticFiles(
  sourceDir: string,
  outputDir: string,
  bundleFileName: string
): Promise<void> {
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = resolve(sourceDir, entry.name);
    if (shouldSkipRootEntry(outputDir, sourcePath)) {
      continue;
    }
    const targetPath = resolve(outputDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryContents(sourcePath, targetPath, new CopyDirectoryOptions(bundleFileName));
      continue;
    }
    await copyBuildFile(sourcePath, targetPath, bundleFileName);
  }
}

async function copyDirectoryContents(
  sourceDir: string,
  targetDir: string,
  options: CopyDirectoryOptions
): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = resolve(sourceDir, entry.name);
    const targetPath = resolve(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryContents(sourcePath, targetPath, options);
      continue;
    }
    await copyBuildFile(sourcePath, targetPath, options.bundleFileName);
  }
}

async function copyBuildFile(sourcePath: string, targetPath: string, bundleFileName?: string): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  if (extname(sourcePath).toLowerCase() === ".html") {
    const html = await readFile(sourcePath, "utf8");
    await writeFile(targetPath, replaceBuildEntrypoint(html, bundleFileName ?? "bundle.js"), "utf8");
    return;
  }
  await copyFile(sourcePath, targetPath);
}

async function copyServeMappingsToBuildOutput(
  outputDir: string,
  mappings: readonly { from: string; to: string }[],
  bundleFileName: string
): Promise<void> {
  for (const mapping of mappings) {
    const sourceInfo = await stat(mapping.from).catch((_error) => null);
    if (!sourceInfo) {
      continue;
    }
    const targetPath = resolve(outputDir, mapping.to);
    if (!isWithinDirectory(outputDir, targetPath)) {
      throw new Error(`Mapped output path escapes build directory: ${mapping.to}`);
    }
    if (sourceInfo.isDirectory()) {
      await copyDirectoryContents(mapping.from, targetPath, new CopyDirectoryOptions(bundleFileName));
      continue;
    }
    await copyBuildFile(mapping.from, targetPath, bundleFileName);
  }
}

export async function buildDirectory(
  input: string,
  out?: string,
  target: TranspileTarget = "optimized",
  jsxOptions: JsxOptions = new JsxOptions(),
  sourceMap = false
): Promise<void> {
  const rootDir = resolve(process.cwd(), input);
  const project = await loadProject(rootDir);
  const bundleInput = project?.bundleEntrypoint;
  if (!bundleInput) {
    throw new Error(`No bundle entrypoint provided. Add "entrypoint" to ${rootDir}/vexascript.json`);
  }
  await ensureRuntimeDependencies(await loadProject(bundleInput));
  const outputDir = resolve(process.cwd(), out ?? project?.buildOutputDir ?? resolve(rootDir, "dist"));
  if (outputDir === rootDir) {
    throw new Error(`Build output directory must not be the project root: ${outputDir}`);
  }

  const bundleFileName = buildOutputFileName(bundleInput);
  const bundleOutputPath = resolve(outputDir, bundleFileName);
  const result = await createBundledModuleArtifacts(bundleInput, target, project, jsxOptions,
    sourceMap ? { sourceMapOutput: bundleOutputPath } : {});
  if (result.errors.length > 0) {
    printDiagnostics(result.errors, result.diagnostics, bundleInput);
    throw new Error(`Compilation failed for ${bundleInput}`);
  }

  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
  await copyBuildRootStaticFiles(rootDir, outputDir, bundleFileName);
  await copyServeMappingsToBuildOutput(outputDir, project?.serveMappings ?? [], bundleFileName);
  await writeJavaScript(bundleOutputPath, result.code, result.sourceMap);

  console.log(`Built: ${rootDir} -> ${outputDir}`);
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) {
      console.warn(`warning: ${warning}`);
    }
  }
}
