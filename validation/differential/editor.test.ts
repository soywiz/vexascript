import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkEditorCase, generateEditorProject, withServer } from "./editor";

test("the editor campaign reproduces projects and includes reexports and cycles", () => {
  const project = generateEditorProject(29);
  assert.deepEqual(project, generateEditorProject(29));
  assert.notDeepEqual(project, generateEditorProject(30));
  assert.match(project["bridge.vx"]!, /export .* from "\.\/api"/);
  assert.match(project["api.vx"]!, /import .* from "\.\/helper"/);
  assert.match(project["helper.vx"]!, /import .* from "\.\/api"/);
});

test("reduction cannot write outside the project or reproduce a failure without its edit", async () => {
  const project = generateEditorProject(29);
  await assert.rejects(checkEditorCase(29, "", { ...project, "../extra.vx": "" }), /filename/);
  const reduced = await checkEditorCase(29, "", { ...project, "main.vx": "" });
  assert.equal(reduced.requests, 0);
  assert.deepEqual(reduced.differences, []);
});

test("the editor campaign stops a server that never answers initialize", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "vexa-timeout-"));
  try {
    const stub = join(cwd, "main.js");
    await writeFile(stub, "setInterval(() => {}, 1000)");
    await assert.rejects(withServer(stub, cwd, async () => {}, 200), /timed out/);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});

const binary = process.env["VEXA_GO"];
if (binary) {
  for (const seed of [3, 29, 36, 68, 132, 164]) {
    test(`real LSP sessions agree across edits, clean analysis and undo (seed ${seed})`, async () => {
      const { differences, requests } = await checkEditorCase(seed, binary);
      assert.deepEqual(differences, []);
      assert.equal(requests, 56);
    });
  }
  test("evidence can replay changes to optional and overloaded imports", async () => {
    const files = {
      "api.vx": "fun step(x: number?): number => x ?? 1\nfun step(x: boolean): number => x ? 1 : 0\n",
      "main.vx": 'import { step } from "./api"\nval answer = step(3)\nconsole.log(answer)\n'
    };
    const result = await checkEditorCase(4, binary, files);
    assert.deepEqual(result.files, files);
    assert.equal(result.requests, 56);
    assert.deepEqual(result.differences, []);
  });
}
