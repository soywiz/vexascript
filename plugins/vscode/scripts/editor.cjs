// Launched by validation/vscode.test.ts with a temporary workspace and profile.
const assert = require("node:assert/strict");
const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const vscode = require("vscode");

async function waitFor(description, check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail("Timed out waiting for " + description);
}

exports.run = async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  assert.equal(root, process.env.VEXA_EDITOR_WORKSPACE);
  const doc = await vscode.workspace.openTextDocument(join(root, "main.vx"));
  const editor = await vscode.window.showTextDocument(doc);
  const api = await vscode.extensions.getExtension("soywiz.vexascript-vscodeext").activate();
  const command = (name, ...args) => vscode.commands.executeCommand("vscode.execute" + name + "Provider", doc.uri, ...args);
  await waitFor("language server", async () => (await command("DocumentSymbol"))?.length);
  assert.equal(api.backend, process.env.VEXA_EXPECT_BACKEND);
  const applied = [];
  const diagnostics = () => vscode.languages.getDiagnostics(doc.uri);
  const select = text => {
    const offset = doc.getText().indexOf(text);
    assert.ok(offset >= 0, text);
    editor.selection = new vscode.Selection(doc.positionAt(offset), doc.positionAt(offset + text.length));
    return editor.selection;
  };
  async function apply(text, kind, expected) {
    const actions = await command("CodeAction", select(text), kind);
    const action = actions.find(item => item.kind?.value === kind && item.edit);
    assert.ok(action, kind + ": " + JSON.stringify(actions.map(a => a.title)));
    assert.ok(await vscode.workspace.applyEdit(action.edit));
    assert.ok(doc.getText().includes(expected), doc.getText());
    applied.push(action.title);
  }
  // Chain the edits in one open buffer. The next provider must see the
  // document version just produced by the previous action.
  await apply("x * 2", "refactor.extract.variable", "const extracted = x * 2\n    const answer = extracted + 1");
  await apply("extracted", "refactor.inline", "const answer = (x * 2) + 1");
  await apply("x * 2", "refactor.extract.function", "func extracted() => x * 2\n    const answer = (extracted()) + 1");

  const before = doc.getText();
  const rename = await command("DocumentRename", select("answer").start, "result");
  assert.equal(rename.get(doc.uri).length, 2);
  assert.ok(await vscode.workspace.applyEdit(rename));
  assert.equal(doc.getText(), before.replaceAll("answer", "result"));
  applied.push("Rename");

  assert.ok(await editor.edit(edit => edit.insert(doc.positionAt(doc.getText().length),
    '\nclass Person {}\nconst ada = Person()\nada.greet("Ada", 3)\n')));
  await waitFor("missing greet diagnostic", () => diagnostics().some(d => d.message.includes("greet")));
  await apply("greet", "quickfix", "func greet(arg1: string, arg2: number): unknown {");
  assert.ok(await doc.save());
  await waitFor("diagnostics after method generation", () => diagnostics().length === 0);
  assert.equal((await command("Definition", doc.positionAt(doc.getText().lastIndexOf("greet")))).length, 1);
  await writeFile(process.env.VEXA_EDITOR_REPORT, JSON.stringify({ backend: api.backend, applied }));
};
