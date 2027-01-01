import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { textModulePlugin } from "./textModulePlugin";

export interface DistributionBuildPaths {
  entryPoint: string;
  viteEntryPoint: string;
  viteTypesPath: string;
  esbuildEntryPoint?: string;
  esbuildTypesPath?: string;
  outputDir: string;
  runtimeDir: string;
}

const runtimeFiles = ["es2025.d.ts", "dom.d.ts", "vexascript.d.vx"] as const;

export async function buildDistribution(paths: DistributionBuildPaths): Promise<void> {
  const outputFile = join(paths.outputDir, "vexa.js");
  const plugins: Record<string, string> = { vite: paths.viteEntryPoint };
  if (paths.esbuildEntryPoint) plugins["esbuild"] = paths.esbuildEntryPoint;
  await rm(paths.outputDir, { recursive: true, force: true });
  await mkdir(paths.outputDir, { recursive: true });
  await Promise.all(
    [
      build({
        entryPoints: [paths.entryPoint],
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node20",
        outfile: outputFile,
        sourcemap: true,
        plugins: [textModulePlugin()],
        external: [
          "commander",
          "vscode-languageserver",
          "vscode-languageserver-textdocument",
          "source-map",
          "esbuild",
        ],
        banner: { js: "#!/usr/bin/env node" },
        logLevel: "error",
      }),
      build({
        entryPoints: plugins,
        splitting: true,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node20",
        outdir: paths.outputDir,
        sourcemap: true,
        plugins: [textModulePlugin()],
        logLevel: "error",
      }),
      ...(paths.esbuildTypesPath ? [copyFile(paths.esbuildTypesPath, join(paths.outputDir, "esbuild.d.ts"))] : []),
      copyFile(paths.viteTypesPath, join(paths.outputDir, "vite.d.ts")),
      ...runtimeFiles.map((fileName) => copyFile(join(paths.runtimeDir, fileName), join(paths.outputDir, fileName)))
    ]
  );
  await chmod(outputFile, 0o755);
}

async function main(): Promise<void> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  await buildDistribution({
    entryPoint: join(rootDir, "vexa-ts", "cli", "cli-bin.ts"),
    viteEntryPoint: join(rootDir, "vexa-ts", "cli", "vitePlugin.ts"),
    viteTypesPath: join(rootDir, "vexa-ts", "cli", "vitePlugin.public.d.ts"),
    esbuildEntryPoint: join(rootDir, "vexa-ts", "cli", "esbuildPlugin.ts"),
    esbuildTypesPath: join(rootDir, "vexa-ts", "cli", "esbuildPlugin.public.d.ts"),
    outputDir: join(rootDir, "dist"),
    runtimeDir: join(rootDir, "vexa-ts", "compiler", "runtime"),
  });
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
