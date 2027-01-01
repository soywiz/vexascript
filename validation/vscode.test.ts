import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runVSCode } from "./vscode";

const executable = process.env["VEXA_EDITOR_VSCODE"];
if (executable) {
  for (const backend of ["go", "typescript"]) {
    test(`${backend} applies refactors, rename and method generation in VS Code`, async t => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "vexa-editor-")));
      t.after(() => rm(root, { force: true, recursive: true, maxRetries: 3 }));
      await copyFile("testFixtures/parity/expression-actions/0.input", join(root, "main.vx"));
      await runVSCode(executable, root, backend, "editor");
    });
  }
}
