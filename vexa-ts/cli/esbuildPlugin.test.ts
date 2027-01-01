import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { build, context } from "esbuild";
import { vexascript } from "./esbuildPlugin";

test("esbuild bundles VexaScript imports, maps both files and invalidates imported constructors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "vexa-esbuild-"));
  const file = (name: string, text: string) => writeFile(join(dir, name), text);
  t.after(() => rm(dir, { recursive: true, force: true }));
  await file("main.vx", 'import { Value } from "./item.vx"\nconsole.log(Value(5).n)');
  await file("item.vx", "export class Value(val n: number)");
  const session = await context({
    absWorkingDir: dir, entryPoints: ["main.vx"], outfile: "out.js", bundle: true,
    write: false, logLevel: "silent", sourcemap: "external", plugins: [vexascript()]
  });
  t.after(() => session.dispose());
  async function check(expected: number) {
    const { outputFiles } = await session.rebuild();
    const code = outputFiles.find(f => f.path.endsWith("out.js"))!.text;
    const map = JSON.parse(outputFiles.find(f => f.path.endsWith(".map"))!.text);
    assert.deepEqual(map.sources.map((s: string) => s.split("/").pop()).sort(), ["item.vx", "main.vx"]);
    assert.ok(map.sourcesContent.some((source: string) => source.includes("Value(5).n")));
    const seen: number[] = [];
    runInNewContext(code, { console: { log: (n: number) => seen.push(n) } }, { timeout: 500 });
    assert.deepEqual(seen, [expected]);
  }
  await check(5);
  await file("item.vx", "export fun Value(v: number) => ({ n: v * 2 })");
  await check(10);
});

test("esbuild reports the original .vx path and source line for syntax errors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "vexa-esbuild-error-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "bad.vx"), "val x = 1\nval y = (x + )");
  await assert.rejects(
    build({ absWorkingDir: dir, entryPoints: ["bad.vx"], bundle: true, write: false, logLevel: "silent", plugins: [vexascript()] }),
    (error: Error) => /bad\.vx:2:/.test(error.message) && /Expected/.test(error.message)
  );
});
