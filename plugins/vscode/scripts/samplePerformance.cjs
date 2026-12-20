// Run via VS Code's --extensionTestsPath from a fresh profile. See ../README.md.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const vscode = require("vscode");

const { projects } = require("./sampleComparison.cjs");
const compare = process.env.VEXA_COMPARE;
assert.ok(!compare || compare === "vx" || compare === "ts", "Use VEXA_COMPARE=vx or ts");
const provider = compare === "ts" ? "vscode.typescript-language-features" : "soywiz.vexascript-vscodeext";

const samples = [
  ["hono/main", "context.req.param", "param"],
  ["hono/server", "it.req.param", "param"],
  ["drizzle/main", "users.name,", "name"],
  ["kysely/main", ".selectFrom(", "selectFrom"],
  ["effect/main", "Effect.flatMap", "flatMap"],
  ["zod/main", "PublicUserSchema.parse", "parse"],
  ["pixi/html", "app.renderer.resize", "resize"],
  ["threejs/html", "cube.rotation.set", "set"]
];

const now = () => performance.now();
const elapsed = (start) => Math.round(now() - start);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (times) => {
  const values = [...times].sort((a, b) => a - b);
  return Math.round((values[Math.floor(values.length / 2)] + values[Math.ceil(values.length / 2) - 1]) / 2);
};

function errors(document) {
  return vscode.languages.getDiagnostics(document.uri).filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
}

async function waitForDiagnostic(document, predicate, start) {
  while (elapsed(start) < 12000) {
    if (predicate(errors(document))) return elapsed(start);
    await delay(15);
  }
  throw new Error(`Timed out waiting for diagnostics in ${document.fileName}. ${errors(document).map((d) => d.message).join(", ")}`);
}

async function measure(root, [sample, text, member]) {
  const start = now();
  const document = await vscode.workspace.openTextDocument(path.join(root, "samples", sample + "." + (compare || "vx")));
  const editor = await vscode.window.showTextDocument(document, { preview: false });
  assert.equal(document.languageId, compare === "ts" ? "typescript" : "vexa");
  assert.equal(document.isDirty, false);
  assert.equal(vscode.workspace.getConfiguration("files", document.uri).get("autoSave"), "off");
  const source = document.getText();
  const offset = source.indexOf(text);
  assert.ok(offset >= 0, `Missing ${text} in ${sample}`);
  const cursor = document.positionAt(offset + text.indexOf(member));
  const end = cursor.translate(0, member.length);
  editor.selection = new vscode.Selection(cursor, cursor);
  editor.revealRange(new vscode.Range(cursor, end));

  async function complete(position) {
    const result = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", document.uri, position);
    return result?.items.some((item) => (typeof item.label === "string" ? item.label : item.label.label) === member);
  }

  // The provider may still be registering when the first document opens.
  while (!await complete(cursor)) {
    assert.ok(elapsed(start) < 15000, `Missing ${member} in ${sample}`);
    await delay(90);
  }
  const ready = elapsed(start);
  assert.ok(vscode.extensions.getExtension(provider)?.isActive, `Inactive provider: ${provider}`);
  await delay(800);
  assert.deepEqual(errors(document).map((d) => d.message), []);

  async function withEdit(range, replacement, run) {
    const changed = now();
    assert.ok(await editor.edit((builder) => builder.replace(range, replacement)));
    try {
      return await run(changed);
    } finally {
      await vscode.commands.executeCommand("undo");
      assert.equal(document.getText(), source);
      assert.equal(document.isDirty, false);
    }
  }

  async function diagnostic(range, replacement, line, pattern) {
    const appears = await withEdit(range, replacement, (changed) => waitForDiagnostic(document,
      (items) => items.some((d) => d.range.start.line === line && pattern.test(d.message)), changed));
    const clears = await waitForDiagnostic(document, (items) => items.length === 0, now());
    return { appears, clears };
  }

  const repeated = [];
  for (let i = 0; i < 6; i++) {
    await delay(55);
    const requested = now();
    assert.ok(await complete(cursor), `Missing ${member} in ${sample}`);
    repeated.push(elapsed(requested));
  }
  const typed = [];
  // Repeating the same edit can reuse the analysis of an identical document.
  for (let length = 1; length <= 3 && length < member.length; length++) {
    const prefix = cursor.translate(0, length);
    await withEdit(new vscode.Range(prefix, end), "", async (changed) => {
      assert.ok(await complete(prefix), `Missing ${member} after a partial edit in ${sample}`);
      typed.push(elapsed(changed));
    });
    await delay(175);
  }
  const eof = document.positionAt(source.length);
  // An unrelated edit requires a fresh lookup even if the cursor is unchanged.
  const afterEdit = await withEdit(new vscode.Range(eof, eof), "\n// unrelated edit\n", async (changed) => {
    assert.ok(await complete(cursor), `Missing ${member} after a separate edit in ${sample}`);
    return elapsed(changed);
  });
  // Let diagnostics for the previous undo settle before timing the next edit.
  await delay(900);
  assert.deepEqual(errors(document).map((d) => d.message), []);
  const local = await diagnostic(new vscode.Range(eof, eof), '\nconst __vexaCheck: number = "wrong"\n', eof.line + 1, /number/);
  const typo = await diagnostic(new vscode.Range(cursor, end), "vexaMissingMember", cursor.line, /vexaMissingMember/);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  return { sample, ready, repeated, typed, afterEdit, local, typo };
}

exports.run = async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const report = { vscode: vscode.version, provider, results: [] };
  const selected = compare ? samples.filter(([id]) => projects.some(name => id === name + "/main")) : samples;
  if (compare) assert.equal(selected.length, projects.length);
  for (const sample of selected) {
    const result = await measure(root, sample);
    report.results.push(result);
    console.log(result.sample, { ready: result.ready, repeated: median(result.repeated),
      typed: median(result.typed), afterEdit: result.afterEdit, local: result.local, typo: result.typo });
    if (process.env.VEXA_EDITOR_REPORT) {
      await fs.writeFile(process.env.VEXA_EDITOR_REPORT, JSON.stringify(report, null, 2) + "\n");
    }
  }
};
