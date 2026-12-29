const assert = require("node:assert/strict");
const { test } = require("node:test");
const { targets, nativeManifest, releaseManifest } = require("./buildGo.cjs");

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
