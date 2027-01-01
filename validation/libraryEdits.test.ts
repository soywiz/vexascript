import assert from "node:assert/strict";
import { test } from "node:test";
import { TextDocument } from "vscode-languageserver-textdocument";
import { hasMemberError, memberEdit } from "./libraryEdits";

test("library edits replace and restore one member using LSP UTF-16 offsets", () => {
  const source = 'val obj = getValue()\r\n"🪄" + obj?.label + other.label\r\n';
  const edit = memberEdit(source, "obj?.^^^label");
  const doc = TextDocument.create("file:///sample.vx", "vexa", 1, source);
  TextDocument.update(doc, [edit.change], 2);
  assert.equal(doc.getText(), source.replace("obj?.label", "obj?.labelTypo"));
  TextDocument.update(doc, [edit.undo], 3);
  assert.equal(doc.getText(), source);
  assert.throws(() => memberEdit(source, ".^^^label"), /ambiguous/);
  assert.throws(() => memberEdit(source, ".^^^missing"), /not found/);
});

test("library edits require a missing-member error on the entire modified identifier", () => {
  const edit = memberEdit("box.size", "box.^^^size");
  const diagnostic = {
    code: "MYL2004", severity: 1 as const, message: "Property 'sizeTypo' does not exist on type 'Box'",
    range: edit.undo.range
  };
  assert.ok(hasMemberError([diagnostic], edit));
  assert.ok(!hasMemberError([], edit));
  assert.ok(!hasMemberError([{ ...diagnostic, severity: 2 }], edit));
  assert.ok(!hasMemberError([{ ...diagnostic, code: "MYL1000" }], edit));
  assert.ok(!hasMemberError([{ ...diagnostic, message: diagnostic.message.replace("size", "name") }], edit));
  assert.ok(!hasMemberError([{ ...diagnostic, range: edit.change.range }], edit));
});
