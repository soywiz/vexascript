const assert = require("node:assert/strict");
const { test } = require("node:test");
const { link, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { targets, nativeManifest, releaseManifest, bundle } = require("./buildGo.cjs");

test("rebuilding the extension replaces the executable without modifying the previous file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vexa-rebundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { id: "host", executable: "vexa", binary: join(root, "compiler") };
  const destination = join(root, target.id, target.executable);
  const previous = join(root, "previous");
  await writeFile(target.binary, "first");
  await bundle(target, root);
  await link(destination, previous);
  await writeFile(target.binary, "next");
  await bundle(target, root);
  assert.equal(await readFile(destination, "utf8"), "next");
  assert.equal(await readFile(previous, "utf8"), "first");
});

test("npm selects one matching optional binary pinned to the CLI version", () => {
  const root = releaseManifest();
  assert.equal(root.bin.vexa, "dist/vexa.js");
  assert.ok(root.bin["vexa-go"]);
  const pairs = new Set();
  for (const target of targets) {
    const pkg = nativeManifest(target);
    assert.deepEqual(pkg.os, [target.platform]);
    assert.deepEqual(pkg.cpu, [target.arch]);
    assert.equal(pkg.version, root.version);
    assert.equal(root.optionalDependencies[pkg.name], root.version);
    assert.equal(pkg.bin["vexa-go"], target.platform === "win32" ? "bin/vexa.exe" : "bin/vexa");
    pairs.add(pkg.os + "-" + pkg.cpu);
  }
  assert.equal(Object.keys(root.optionalDependencies).length, targets.length);
  assert.deepEqual(targets.filter((target) => target.vscode).map((target) => target.id).sort(), [
    "darwin-arm64", "darwin-x64", "linux-arm", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"
  ]);
  assert.equal(pairs.size, targets.length);
  for (const platform of ["linux", "win32", "darwin"]) {
    for (const arch of ["x64", "arm64"]) assert.ok(pairs.has(platform + "-" + arch));
  }
  assert.ok(pairs.has("linux-arm"));
});
