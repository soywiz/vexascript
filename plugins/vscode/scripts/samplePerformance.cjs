// Run via VS Code's --extensionTestsPath from a fresh profile. See ../README.md.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const vscode = require("vscode");

const { selectSamples } = require("./sampleComparison.cjs");
const compare = process.env.VEXA_COMPARE;
const hintsOnly = process.env.VEXA_HINTS_ONLY === "1";
assert.ok(!compare || !hintsOnly, "Use VEXA_HINTS_ONLY with the repository samples");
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

// Exercise the real hint provider without introducing any of the benchmark's
// intentional errors. Catch transient diagnostics as well as the final state.
async function checkHints(document, sample) {
  const version = document.version;
  const messages = new Set();
  function collect() {
    for (const error of errors(document)) messages.add(`${error.range.start.line + 1} ${error.message}`);
  }
  const listener = vscode.languages.onDidChangeDiagnostics(collect);
  try {
    collect();
    const start = now();
    const range = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
    // Wait for provider registration, without warming hover or completion.
    while (!(await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", document.uri))?.length) {
      assert.ok(elapsed(start) < 15000, `Missing document symbols in ${sample}`);
      await delay(100);
    }
    async function request() {
      const hints = await vscode.commands.executeCommand("vscode.executeInlayHintProvider", document.uri, range);
      assert.ok(hints?.length, `Missing inlay hints in ${sample}`);
      return hints.map(({ position, label, kind }) => ({
        line: position.line, character: position.character, kind,
        label: typeof label === "string" ? label : label.map(part => part.value).join("")
      })).sort((a, b) => a.line - b.line || a.character - b.character || a.kind - b.kind);
    }
    const requested = now();
    const annotations = await request();
    const first = elapsed(requested);
    await delay(800);
    assert.deepEqual(await request(), annotations, `Inlay hints changed without an edit in ${sample}`);
    collect();
    assert.equal(document.version, version, `Document changed during the read-only check of ${sample}`);
    assert.deepEqual([...messages], [], sample);
    assert.equal(document.isDirty, false);
    return { sample, hints: annotations.length, first, annotations };
  } finally {
    listener.dispose();
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  }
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
  if (hintsOnly) return checkHints(document, sample);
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
    assert.equal(document.getText(), source, `Unexpected changes before editing ${sample}`);
    const changed = now();
    assert.ok(await editor.edit((builder) => builder.replace(range, replacement)));
    const editedVersion = document.version;
    try {
      return await run(changed);
    } finally {
      // Undo targets the focused control, which can change during startup.
      // Only revert the initially clean document if our edit is still current.
      const restoring = now();
      while (document.isDirty && elapsed(restoring) < 3000) {
        assert.equal(document.version, editedVersion, `Unexpected changes while editing ${sample}`);
        await vscode.commands.executeCommand("workbench.action.files.revert", document.uri);
        // A busy workbench can ignore a command or deliver its change later.
        const request = now();
        while (document.isDirty && elapsed(request) < 250) await delay(15);
      }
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
  // Let diagnostics for the restored document settle before timing the next edit.
  await delay(900);
  assert.deepEqual(errors(document).map((d) => d.message), []);
  const local = await diagnostic(new vscode.Range(eof, eof), '\nconst __vexaCheck: number = "wrong"\n', eof.line + 1, /number/);
  const typo = await diagnostic(new vscode.Range(cursor, end), "vexaMissingMember", cursor.line, /vexaMissingMember/);
  const receiver = {};
  if (sample === "pixi/html") {
    function atFragment(fragment) {
      const offset = source.indexOf(fragment);
      assert.ok(offset >= 0, `Missing ${fragment} in ${sample}`);
      return document.positionAt(offset);
    }
    function afterLine(fragment) {
      const end = document.lineAt(atFragment(fragment)).range.end;
      return new vscode.Range(end, end);
    }
    // Keep the entire repository open. Other projects define unrelated
    // extension methods with the same name as the one imported here.
    async function checkCall(fragment, name, file, expected) {
      const at = atFragment(fragment).translate(0, fragment.indexOf(name));
      const inside = at.translate(0, 1);
      const query = (command, position) => vscode.commands.executeCommand(command, document.uri, position);
      const [target] = await query("vscode.executeDefinitionProvider", inside);
      assert.equal(path.basename((target?.uri ?? target?.targetUri)?.fsPath ?? ""), file);
      const [hover] = await query("vscode.executeHoverProvider", inside);
      const help = await query("vscode.executeSignatureHelpProvider", at.translate(0, name.length + 1));
      const signature = help?.signatures[help.activeSignature ?? 0]?.label;
      assert.match(signature, expected);
      assert.equal(help.signatures.filter(item => item.label === signature).length, 1, name);
      const result = signature.slice(signature.lastIndexOf(": ") + 2);
      assert.ok(hover?.contents.some(content => (content.value ?? content).includes(`=> ${result}`)), name);
      return signature;
    }
    receiver.roundRectSignature = await checkCall("roundRect(", "roundRect", "Graphics.d.ts",
      /^roundRect\(x: number, y: number, w: number, h: number, radius\?: number\): Graphics$/);
    receiver.resizeSignature = await checkCall("app.renderer.resize(", "resize", "AbstractRenderer.d.ts",
      /^resize\(desiredScreenWidth: number, desiredScreenHeight: number, resolution\?: number\): void$/);
    receiver.fillSignature = await checkCall("fill(0xff6b35)", "fill", "Graphics.d.ts", /^fill\(style\?: FillInput\): Graphics$/);
    const extension = /^addTo\(other: Container\): (void|Container)$/;
    receiver.addToSignature = await checkCall("    addTo(stage)", "addTo", "utils.vx", extension);
    assert.equal(await checkCall("..addTo(stage)", "addTo", "utils.vx", extension), receiver.addToSignature);
    // Keep the preceding call in place. Replacing a complete identifier can
    // hide failures when typing a new statement or a new cascade operation.
    for (const [anchor, prefix, name, detail] of [
      ["roundRect(", "roundRec", "roundRect", "In-scope method: (x: number, y: number, w: number, h: number, radius?: number) => Graphics"],
      ["fill(0xff6b35)", "fil", "fill", "In-scope method: (style?: FillInput) => Graphics"],
      ["..addTo(stage)", "..addT", "addTo", "Extension method: Container"]
    ]) {
      const range = afterLine(anchor);
      const text = "\n    " + prefix;
      receiver[name] = await withEdit(range, text, async () => {
        const at = document.positionAt(document.offsetAt(range.start) + text.length);
        const result = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", document.uri, at);
        if (name === "roundRect") {
          const methods = result.items.filter(item => item.detail?.startsWith("In-scope method: "));
          receiver.methods = methods.map(item => {
            const label = item.label.label ?? item.label;
            assert.equal(item.insertText?.value, label + "($1)", label);
            return { label, detail: item.detail, sortText: item.sortText };
          });
          const byName = new Map(receiver.methods.map(item => [item.label, item]));
          assert.equal(byName.size, receiver.methods.length);
          assert.equal(byName.get("addChildAt")?.detail, "In-scope method: <U extends Container>(child: U, index: number) => U");
          assert.ok(byName.has("isInteractive"));
          assert.ok(byName.has("addEventListener"));
          assert.ok(!byName.has("mixin"));
          const fields = result.items.filter(item => item.detail?.startsWith("In-scope variable: ") &&
            /^1-\d-\d-0-/.test(item.sortText));
          receiver.properties = fields.map(item => {
            const label = item.label.label ?? item.label;
            assert.equal(item.insertText?.value, undefined, label);
            return { label, kind: item.kind, sortText: item.sortText };
          });
          for (const field of ["cullable", "accessible", "onclick", "onRender"]) {
            assert.ok(receiver.properties.some(item => item.label === field), field);
          }
        }
        const matches = result.items.filter(item => (item.label.label ?? item.label) === name);
        assert.equal(matches.length, 1, `Expected one ${name} completion`);
        const [item] = matches;
        assert.equal(item.detail, detail);
        assert.equal(item.insertText.value, name + "($1)");
        assert.equal(item.additionalTextEdits?.length ?? 0, 0);
        return { detail: item.detail, snippet: item.insertText.value };
      });
    }
    const body = afterLine("..appendChild(app.canvas)");
    receiver.missing = await diagnostic(body, "\n    ..appendChildUNEXISTANT()", body.end.line + 1,
      /Property 'appendChildUNEXISTANT' does not exist on type 'HTMLElement'/);
  }
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  return { sample, ready, repeated, typed, afterEdit, local, typo, ...(receiver.missing && { receiver }) };
}

exports.run = async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const report = { vscode: vscode.version, provider, results: [] };
  const cases = hintsOnly ? [...samples, ["preact/html"], ["trpc/main"],
    ["question-kingdom/src/game/scripts/PlayerController"], ["question-kingdom/src/game/scripts/WaterSurfaceAnimation"]] : samples;
  const selected = selectSamples(cases, compare, process.env.VEXA_SAMPLE);
  for (const sample of selected) {
    const result = await measure(root, sample);
    if (compare !== "ts") {
      report.backend = vscode.extensions.getExtension(provider).exports.backend;
      if (process.env.VEXA_EXPECT_BACKEND) assert.equal(report.backend, process.env.VEXA_EXPECT_BACKEND);
    }
    report.results.push(result);
    console.log(result.sample, hintsOnly ? { hints: result.hints } : { ready: result.ready, repeated: median(result.repeated),
      typed: median(result.typed), afterEdit: result.afterEdit, local: result.local, typo: result.typo });
    if (process.env.VEXA_EDITOR_REPORT) {
      await fs.writeFile(process.env.VEXA_EDITOR_REPORT, JSON.stringify(report, null, 2) + "\n");
    }
  }
};
