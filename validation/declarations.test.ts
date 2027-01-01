import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runCommandCapture } from "../vexa-ts/cli/io";

const fixtures = resolve("testFixtures/parity/declaration");
const compilers = [
  { name: "TypeScript", command: process.execPath, args: [
    "--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs", "vexa-ts/cli/cli.ts"
  ] }
];
const native = process.env["VEXA_GO"];
if (native) compilers.push({ name: "Go", command: resolve(native), args: [] });

for (const { name, command, args } of compilers) {
  test(`${name} declarations compile and run in a strict TypeScript consumer`, async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-declarations-"));
    try {
      await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
      async function tsc(...args: string[]) {
        const result = await runCommandCapture(process.execPath, [
          resolve("node_modules/typescript/bin/tsc"), "--strict", "--target", "es2022", "--module", "nodenext", ...args
        ], { cwd: root });
        assert.equal(result.code, 0, result.stdout + result.stderr);
      }
      // Compile the upstream package with the official compiler. VexaScript
      // sees the emitted declarations and JS through a normal package import.
      const upstream = join(root, "node_modules", "typed-upstream");
      await mkdir(upstream, { recursive: true });
      await copyFile(join(fixtures, "upstream.ts"), join(root, "upstream.ts"));
      await writeFile(join(upstream, "package.json"), JSON.stringify({
        name: "typed-upstream", type: "module", main: "upstream.js", types: "upstream.d.ts"
      }));
      await tsc("--declaration", "--outDir", upstream, "upstream.ts");
      async function build(source: string, ...options: string[]) {
        await copyFile(join(fixtures, source), join(root, source));
        return runCommandCapture(command, [...args, "build", join(root, source), "--declaration", ...options]);
      }
      const invalid = await build("invalid.vx");
      assert.equal(invalid.code, 1, invalid.stdout);
      assert.match(invalid.stderr, /MYL2008: Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number'/);
      await assert.rejects(readFile(join(root, "invalid.d.ts")), { code: "ENOENT" });
      for (const [module, path] of Object.entries({ api: "api.d.ts", extra: "extra.d.ts", privacy: "public.d.mts" })) {
        const options = module === "privacy" ? ["-o", join(root, "public.mjs")] : [];
        const result = await build(module + ".vx", ...options);
        assert.equal(result.code, 0, result.stderr);
        const declaration = await readFile(join(root, path), "utf8");
        assert.equal(declaration, await readFile(join(fixtures, path + ".expected"), "utf8"));
      }
      await copyFile(join(fixtures, "consumer.ts"), join(root, "consumer.ts"));
      await tsc("consumer.ts");
      const executed = await runCommandCapture(process.execPath, ["consumer.js"], { cwd: root });
      assert.equal(executed.code, 0, executed.stderr);
      assert.equal(executed.stdout, "42 8 Hello Ada 5 6\nOK\n");
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
}
