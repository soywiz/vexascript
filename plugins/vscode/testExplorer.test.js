const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const { isTestPath, selectFiles, mergeCoverage, failurePosition } = require("./testExplorer.js");
const { compilerCommand } = require("./server.js");

test("Test Explorer only selects workspace tests outside generated directories", () => {
  for (const dir of ["nested/node_modules", "dist", ".git"]) {
    assert.equal(isTestPath(dir + "/hidden.test.vx"), false);
  }
  assert.equal(isTestPath("project\\dist\\hidden.test.vx"), false);
  assert.equal(isTestPath("src/math.vx"), false);
  assert.equal(isTestPath("src/distinct/sample.test.vx"), true);
  const items = new Map([["a", { id: "a" }], ["b", { id: "b" }]]);
  const all = [...items.values()];
  assert.deepEqual(selectFiles(items, {}), all);
  assert.deepEqual(selectFiles(items, { include: [] }), []);
  assert.deepEqual(selectFiles(items, { include: all, exclude: [all[1]] }), all.slice(0, 1));
});

test("Test Explorer merges LCOV hits by original line and skips generated JavaScript", () => {
  const coverage = new Map();
  mergeCoverage(coverage, "SF:lib/my test.vx\r\nDA:1,0\r\nDA:5,3\r\nend_of_record\r\nSF:out.mjs\nDA:1,20\n", ".");
  mergeCoverage(coverage, "SF:lib/my test.vx\nDA:1,1\nDA:5,2\nDA:9,0\nend_of_record", ".");
  assert.deepEqual([...coverage.keys()], [path.resolve("lib/my test.vx")]);
  assert.deepEqual([...coverage.values()][0], new Map([[1, 1], [5, 5], [9, 0]]));
});

test("Test Explorer uses the selected bundled compiler without a workspace shell", () => {
  const ts = compilerCommand(__dirname, "typescript");
  assert.equal(ts.command, process.execPath);
  assert.deepEqual(ts.args, [path.join(__dirname, "dist/vexa.mjs")]);
  assert.equal(ts.env.ELECTRON_RUN_AS_NODE, "1");
  const go = compilerCommand(__dirname, "go");
  assert.ok(go.command.startsWith(path.join(__dirname, "dist/native/")));
  assert.deepEqual(go.args, []);
});

test("Test Explorer identifies the assertion frame or compile diagnostic in this file", () => {
  const file = "/project with spaces/example.test.vx";
  const failure = `test at ${file}:1:1\n    at TestContext.<anonymous> (${file}:4:8)\n`;
  assert.deepEqual(failurePosition(failure, file), [3, 7]);
  assert.deepEqual(failurePosition(file + ":5:3 - error MYL1000", file), [4, 2]);
  assert.equal(failurePosition("at /other/example.test.vx:1:1", file), undefined);
});
