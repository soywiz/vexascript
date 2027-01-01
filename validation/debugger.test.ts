import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SourceMap } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { runCommandCapture } from "../vexa-ts/cli/io";
import { runVSCode } from "./vscode";
import { TextDocument } from "vscode-languageserver-textdocument";
import { AnalysisSessionCache } from "../vexa-ts/compiler/editor/analysisSession";
import { transpile } from "../vexa-ts/compiler/runtime/transpile";

test("test bindings are typed and scoped to test documents", () => {
  const cache = new AnalysisSessionCache();
  const source = 'test("example") { assert(true) }';
  const diagnostics = (name: string, version: number, text: string) =>
    cache.getForDocument(TextDocument.create("file:///workspace/" + name, "vexa", version, text)).semanticIssues;
  assert.deepEqual(diagnostics("sum.test.vx", 1, source), []);
  assert.ok(diagnostics("sum.test.vx", 2, source.replace("true", '"wrong"')).some(issue =>
    issue.message.includes("boolean")));
  assert.ok(diagnostics("sum.vx", 1, source).some(issue => issue.message.includes("Undefined variable 'test'")));
});

test("identical block statements retain their distinct lines with and without output padding", () => {
  const source = "\n\nfun repeat() {\n  console.log(1)\n\n  console.log(1)\n}\n";
  for (const preserveSourceLineOffsets of [true, false]) {
    const result = transpile(source, { preserveSourceLineOffsets });
    assert.deepEqual(result.errors, []);
    assert.ok(result.sourceMap);
    const map = new SourceMap(JSON.parse(result.sourceMap));
    const actual = result.code.split("\n").flatMap((line, i) => {
      if (!line.includes("console.log")) return [];
      const entry = map.findEntry(i, 0);
      assert.ok("originalLine" in entry);
      return [entry.originalLine];
    });
    assert.deepEqual(actual, [3, 5]);
  }
});

const go = process.env["VEXA_GO"];
const compilers = [
  { backend: "typescript", command: process.execPath, args: ["--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs", "vexa-ts/cli/cli.ts"] },
  ...(go ? [{ backend: "go", command: resolve(go), args: [] }] : [])
];

for (const { backend, command, args } of compilers) {
  test(`${backend} compiles one test without running it and maps failures to the original assertion`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vexa-test-debug-")));
    t.after(() => rm(root, { force: true, recursive: true }));
    const source = `test("fails at the assertion") {
  val count = 2

  assert(count == 3, "wrong count")
}
`;
    const input = join(root, "failure.test.vx");
    const output = join(root, "compiled.mjs");
    await writeFile(input, source);
    const build = (...paths: string[]) => runCommandCapture(command, [...args, "test", "--compile-out", output, ...paths]);
    const compiled = await build(input);
    assert.equal(compiled.code, 0, compiled.stderr);
    assert.equal(compiled.stdout, "");
    const js = await readFile(output, "utf8");
    const payload = js.split("base64,").pop();
    assert.ok(payload);
    const map = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    assert.deepEqual(map.sourcesContent, [source]);
    const failure = await runCommandCapture(process.execPath, ["--enable-source-maps", output]);
    assert.equal(failure.code, 1);
    assert.ok(failure.stdout.includes(`${input}:4:`), failure.stdout + failure.stderr);
    const second = join(root, "other.test.vx");
    await writeFile(second, source);
    const multiple = await build(input, second);
    assert.equal(multiple.code, 1);
    assert.match(multiple.stderr, /one .test.vx file/);
    assert.equal(await readFile(output, "utf8"), js);
  });

  test(`${backend} maps lowered control flow inside a bundled class to the original project`, async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vexa-project-debug-")));
    t.after(() => rm(root, { force: true, recursive: true }));
    const source = `export class Shape(val size: number) {
  fun describe(flag: boolean): string {
    flag || return "hidden"
    return match (size) {
      1 -> {
        val label = "single"
        label
      }
      else -> "many"
    }
  }
}
`;
    await writeFile(join(root, "shape.vx"), source);
    await writeFile(join(root, "main.vx"), 'import { Shape } from "./shape.vx"\nconsole.log(Shape(1).describe(true))');
    await writeFile(join(root, "vexascript.json"), '{"entrypoint":"main.vx"}');
    const result = await runCommandCapture(command, [...args, "build", root, "--source-map"]);
    assert.equal(result.code, 0, result.stderr);
    const output = join(root, "dist/main.js");
    const js = (await readFile(output, "utf8")).split("\n");
    const map = new SourceMap(JSON.parse(await readFile(output + ".map", "utf8")));
    for (const [generated, original] of [
      ["this.size =", "class Shape"], ["describe(flag)", "fun describe"],
      ['return "hidden"', "flag ||"], ["const label", "val label"], ["return label", "label"]
    ] as const) {
      const row = js.findIndex(line => line.includes(generated));
      const origin = source.split("\n").findIndex(line => original === "label" ? line.trim() === original : line.includes(original));
      assert.ok(row >= 0 && origin >= 0, generated);
      const entry = map.findEntry(row, 0);
      assert.ok("originalLine" in entry);
      assert.equal(entry.originalSource, "../shape.vx");
      assert.equal(entry.originalLine, origin, generated);
    }
  });

  for (const mode of ["build", "bundle"]) {
    test(`${backend} ${mode} maps nested and asynchronous frames to the original VexaScript modules`, async (t) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "vexa debug ")));
      t.after(() => rm(root, { force: true, recursive: true }));
      await cp("validation/debugger", root, { recursive: true });
      await mkdir(join(root, "out/lib"), { recursive: true });
      await writeFile(join(root, "package.json"), '{"type":"module"}');
      const names = ["lib/math", "main"];
      for (const name of mode === "bundle" ? ["main"] : names) {
        const input = join(root, name + ".vx");
        const output = join(root, "out", name + ".js");
        const flags = mode === "bundle" ? ["--source-map", "--platform", "node"] : [];
        const result = await runCommandCapture(command, [...args, mode, input, "--out", output, ...flags]);
        assert.equal(result.code, 0, result.stderr);
        const map = JSON.parse(await readFile(output + ".map", "utf8"));
        const inputs = mode === "bundle" ? names.map(name => join(root, name + ".vx")) : [input];
        assert.deepEqual(map.sourcesContent, await Promise.all(inputs.map(path => readFile(path, "utf8"))));
        assert.deepEqual(map.sources, inputs.map(path => relative(dirname(output), path).replace(/\\/g, "/")));
      }
      const result = await runCommandCapture(process.execPath, ["--enable-source-maps", join(root, "out/main.js")]);
      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout.includes("got 42"), result.stdout);
      if (mode === "bundle") {
        assert.match(result.stdout, /__vexaAwaitModule .*main\.js:/, "Runtime scaffolding should stay unmapped");
      }
      for (const [file, marker] of [["lib/math.vx", "new Error"], ["main.vx", "twice(base)"]] as const) {
        const path = join(root, file);
        const lines = (await readFile(path, "utf8")).split("\n");
        const line = lines.findIndex((text) => text.includes(marker)) + 1;
        assert.ok(line > 0 && result.stdout.includes(`${path}:${line}:`), result.stdout);
      }
      const vscode = process.env["VEXA_DEBUG_VSCODE"];
      if (vscode) await runVSCode(vscode, root, backend, "debugger");
    });
  }
}
