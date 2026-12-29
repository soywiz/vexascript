const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const { startServer } = require("./server.js");
const manifest = require("./package.json");

function start(backend, launch = async (command, args) => ({ command, args })) {
  return startServer({ extensionPath: __dirname, backend, log() {}, launch });
}

test("VS Code defaults to its own bundled Go server and reports the active backend", async () => {
  const setting = manifest.contributes.configuration.properties["vexa.lsp.backend"];
  assert.equal(setting.default, "go");
  const { backend, child } = await start(setting.default);
  assert.equal(backend, "go");
  assert.deepEqual(child.args, ["lsp", "--stdio"]);
  assert.equal(child.command, path.join(__dirname, "dist", "native", process.platform + "-" + process.arch,
    process.platform === "win32" ? "vexa.exe" : "vexa"));
});

test("explicit TypeScript and missing native binaries use the bundled JS server", async () => {
  const ts = await start("typescript");
  assert.equal(ts.backend, "typescript");
  assert.equal(ts.child.command, process.execPath);
  assert.deepEqual(ts.child.args, [path.join(__dirname, "dist", "vexa.mjs"), "--lsp", "--stdio"]);
  const fallback = await start("go", async (command, args) => {
    if (command !== process.execPath) throw new Error("Missing binary");
    return { command, args };
  });
  assert.deepEqual(fallback, ts);
  await assert.rejects(start("go", async () => { throw new Error("Both failed"); }), /Both failed/);
});
