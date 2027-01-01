import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommandCapture } from "../vexa-ts/cli/io";

// Each invocation gets a disposable user profile and a private extension
// directory. Callers must also supply a temporary workspace.
export async function runVSCode(
  executable: string, root: string, backend: string, suite: "debugger" | "editor"
): Promise<void> {
  const prefix = suite === "debugger" ? "VEXA_DEBUG" : "VEXA_EDITOR";
  const profile = await mkdtemp(join(tmpdir(), "vexa-" + suite + "-profile-"));
  try {
    await mkdir(join(root, ".vscode"), { recursive: true });
    await writeFile(join(root, ".vscode/settings.json"), JSON.stringify({ "vexa.lsp.backend": backend }));
    const report = join(profile, suite + ".json");
    const result = await runCommandCapture(executable, [
      "--disable-extensions", "--skip-welcome", "--skip-release-notes", "--disable-updates",
      "--disable-workspace-trust", "--new-window",
      "--user-data-dir=" + join(profile, "user"), "--extensions-dir=" + join(profile, "extensions"),
      "--extensionDevelopmentPath=" + resolve(process.env[prefix + "_EXTENSION"] || "plugins/vscode"),
      "--extensionTestsPath=" + resolve("plugins/vscode/scripts/" + suite + ".cjs"), root
    ], { env: { ...process.env, [prefix + "_WORKSPACE"]: root, VEXA_EXPECT_BACKEND: backend, VEXA_EDITOR_REPORT: report } });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    console.log(await readFile(report, "utf8"));
  } finally {
    await rm(profile, { force: true, recursive: true, maxRetries: 3 });
  }
}
