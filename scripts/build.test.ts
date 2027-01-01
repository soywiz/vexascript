import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "../vexa-ts/compiler/test/expect";
import { buildDistribution } from "./build";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("distribution build", () => {
  it("creates the bundled CLI, build plugins, public types, and runtime declarations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-build-"));
    temporaryDirectories.push(root);
    const runtimeDir = join(root, "runtime");
    const outputDir = join(root, "dist");
    const entryPoint = join(root, "entry.ts");
    const viteEntryPoint = join(root, "vite-entry.ts");
    const viteTypesPath = join(root, "vite.d.ts");
    const esbuildEntryPoint = join(root, "esbuild-entry.ts");
    const esbuildTypesPath = join(root, "esbuild.d.ts");
    const textModulePath = join(root, "runtime-source.d.ts");
    await mkdir(runtimeDir);
    await writeFile(
      entryPoint,
      'import runtimeSource from "./runtime-source.d.ts?text";\nconsole.log("portable build", runtimeSource);\n',
      "utf8"
    );
    await Promise.all([
      writeFile(textModulePath, "declare const textModulePluginWorks: true;\n", "utf8"),
      writeFile(viteEntryPoint, 'export const vexascript = () => ({ name: "vexascript" });\n', "utf8"),
      writeFile(viteTypesPath, "export declare const vexascript: () => { name: string };\n", "utf8"),
      writeFile(esbuildEntryPoint, 'export { vexascript as default } from "./vite-entry";\n'),
      writeFile(esbuildTypesPath, 'export { vexascript as default } from "./vite.js";\n'),
      writeFile(join(runtimeDir, "es2025.d.ts"), "declare const es2025: true;\n", "utf8"),
      writeFile(join(runtimeDir, "dom.d.ts"), "declare const dom: true;\n", "utf8"),
      writeFile(join(runtimeDir, "vexascript.d.vx"), "declare const vexa: true;\n", "utf8"),
    ]);

    await buildDistribution({
      entryPoint, viteEntryPoint, viteTypesPath, esbuildEntryPoint, esbuildTypesPath, outputDir, runtimeDir
    });

    const bundle = await readFile(join(outputDir, "vexa.js"), "utf8");
    expect(bundle.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(bundle).toContain("portable build");
    expect(bundle).toContain("textModulePluginWorks");
    expect(await readFile(join(outputDir, "vite.js"), "utf8")).toContain("vexascript");
    expect(await readFile(join(outputDir, "vite.d.ts"), "utf8")).toContain("declare const vexascript");
    expect((await stat(join(outputDir, "vite.js.map"))).isFile()).toBe(true);
    expect(await readFile(join(outputDir, "esbuild.d.ts"), "utf8")).toContain("vexascript as default");
    expect((await stat(join(outputDir, "esbuild.js.map"))).isFile()).toBe(true);
    await writeFile(join(outputDir, "package.json"), '{"type":"module"}');
    const build = await import(join(outputDir, "esbuild.js"));
    expect(build.default().name).toBe("vexascript");
    expect(await readFile(join(outputDir, "es2025.d.ts"), "utf8")).toContain("es2025");
    expect(await readFile(join(outputDir, "dom.d.ts"), "utf8")).toContain("dom");
    expect(await readFile(join(outputDir, "vexascript.d.vx"), "utf8")).toContain("vexa");
    expect((await stat(join(outputDir, "vexa.js.map"))).isFile()).toBe(true);

    if (process.platform !== "win32") {
      expect((await stat(join(outputDir, "vexa.js"))).mode & 0o111).not.toBe(0);
    }
  });

  it("exports both build plugins without adding Vite as a package dependency", async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      exports?: Record<string, unknown>;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };

    expect(packageJson.exports?.["./vite"]).toEqual({
      types: "./dist/vite.d.ts",
      import: "./dist/vite.js",
      default: "./dist/vite.js"
    });
    expect(packageJson.dependencies?.["vite"]).toBeUndefined();
    expect(packageJson.exports?.["./esbuild"]).toEqual({
      types: "./dist/esbuild.d.ts",
      import: "./dist/esbuild.js",
      default: "./dist/esbuild.js"
    });
    expect(packageJson.peerDependencies?.["vite"]).toBeUndefined();
  });
});
