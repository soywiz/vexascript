// Run in a temporary copy of testFixtures/parity/quoted-fields. See ../README.md.
const assert = require("node:assert/strict");
const { writeFile } = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const vscode = require("vscode");

exports.run = async function run() {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  assert.equal(path.resolve(process.env.VEXA_SWITCH_WORKSPACE), root);
  const open = (file) => vscode.workspace.openTextDocument(path.join(root, file));
  const model = await open("model.vx");
  const view = await open("view.vx");
  await vscode.window.showTextDocument(view);
  const extension = vscode.extensions.getExtension("soywiz.vexascript-vscodeext");
  const api = await extension.activate();
  const command = (name, ...args) => vscode.commands.executeCommand("vscode.execute" + name + "Provider", view.uri, ...args);
  const quoted = view.positionAt(view.getText().indexOf('typed["balance"]') + 'typed["'.length + 1);
  const dot = view.positionAt(view.getText().indexOf("typed.balance") + "typed.".length);
  const range = new vscode.Range(view.positionAt(0), view.positionAt(view.getText().length));
  const annotations = async () => (await command("InlayHint", range)).map(({ position, label, kind }) =>
    [position.line, position.character, label, kind]);
  async function setTypes(enabled) {
    await vscode.workspace.getConfiguration("vexa").update("inlayHints.types", enabled, vscode.ConfigurationTarget.Workspace);
    for (let i = 0; i < 50; i++) {
      const current = await annotations();
      if (current.length && current.some((hint) => hint[3] === vscode.InlayHintKind.Type) === enabled) return;
      await delay(100);
    }
    assert.fail("The server did not apply the type hint setting");
  }
  const results = [];
  for (const backend of ["go", "typescript", "go"]) {
    if (results.length) {
      await vscode.workspace.getConfiguration("vexa").update("lsp.backend", backend, vscode.ConfigurationTarget.Workspace);
    }
    // The new process can be running before its providers are registered.
    for (let i = 0; i < 180; i++) {
      if (api.backend === backend && (await command("DocumentSymbol"))?.length) break;
      await delay(200);
    }
    assert.equal(api.backend, backend);
    assert.ok((await command("DocumentSymbol")).length);
    if (results.length) {
      assert.deepEqual(await annotations(), results[0].hints.filter((hint) => hint[3] === vscode.InlayHintKind.Parameter));
      await setTypes(true);
    }
    const hints = await annotations();
    assert.equal(hints.filter(([, , label]) => label === "x: ").length, 2);
    if (results.length) assert.deepEqual(hints, results[0].hints);
    const refs = await command("Reference", quoted);
    const defs = await command("Definition", quoted);
    const rename = await command("DocumentRename", quoted, "total");
    const edits = rename.entries().flatMap(([uri, changes]) => changes.map(({ range, newText }) => {
      assert.equal(newText, "total");
      return new vscode.Location(uri, range);
    }));
    const locations = (items) => items.map(({ uri, range }) =>
      [path.basename(uri.fsPath), range.start.line, range.start.character, range.end.character].join("/")).sort();
    assert.equal(refs.length, 7);
    assert.deepEqual(locations(refs), locations(edits));
    if (results.length) assert.deepEqual(locations(refs), results[0].references);
    assert.equal(defs.length, 1);
    assert.equal((defs[0].targetUri ?? defs[0].uri).toString(), model.uri.toString());
    assert.ok((await command("Hover", dot.translate(0, 1))).length);
    const completion = await command("CompletionItem", dot);
    assert.ok(completion.items.some(item => item.label === "balance"));
    assert.ok(Array.isArray(await command("FormatDocument", { tabSize: 2, insertSpaces: true })));
    results.push({ backend, references: locations(refs), hints });
    if (results.length < 3) await setTypes(false);
  }
  await writeFile(process.env.VEXA_EDITOR_REPORT, JSON.stringify(results, null, 2) + "\n");
};
