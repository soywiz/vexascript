import { TextDocument } from "vscode-languageserver-textdocument";
import type { CodeAction } from "vscode-languageserver/node.js";
import { describe, expect, it } from "../test/expect";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { createAnalysisSession } from "./analysisSession";
import { collectCodeActions } from "./codeActionsAggregate";

const uri = "file:///demo.vx";

async function select(marked: string, selection: string) {
  const { source, line, character } = sourceWithCursor(marked);
  const { ast, analysis } = createAnalysisSession(source);
  const actions = await collectCodeActions({
    uri, text: source, ast, analysis,
    range: { start: { line, character }, end: { line, character: character + selection.length } },
    diagnostics: [], sourceRoots: [],
    canonicalSyntax: { immutableDeclaration: "val", functionDeclaration: "fun" }
  });
  const doc = TextDocument.create(uri, "vexa", 1, source);
  function apply(action: CodeAction): string {
    const changed = TextDocument.applyEdits(doc, action.edit!.changes![uri]!);
    const checked = createAnalysisSession(changed);
    expect(checked.parserErrors).toEqual([]);
    expect(checked.semanticIssues).toEqual([]);
    return changed;
  }
  return { actions: actions.filter(action => action.kind?.startsWith("refactor.")), apply };
}

describe("expression refactors", () => {
  it("extracts a local declaration without changing line endings or capturing a name", async () => {
    const { actions, apply } = await select(
      "fun scale(extracted: number): number {\r\n\tval result = ^^^extracted * 2 + 1\r\n\treturn result\r\n}",
      "extracted * 2"
    );
    expect(actions.map(action => action.kind)).toEqual(["refactor.extract.variable", "refactor.extract.function"]);
    expect(apply(actions[0]!)).toContain("\tval extracted2 = extracted * 2\r\n\tval result = extracted2 + 1");
    expect(apply(actions[1]!)).toContain("\tfun extracted2() => extracted * 2\r\n\tval result = extracted2() + 1");
  });

  it("inlines a single adjacent read and keeps operator precedence", async () => {
    const { actions, apply } = await select("fun f(x: number): number {\n  val ^^^a = x + 1\n  return a * 2\n}", "a");
    expect(actions.map(action => action.kind)).toEqual(["refactor.inline"]);
    expect(apply(actions[0]!)).toBe("fun f(x: number): number {\n  return (x + 1) * 2\n}");
  });

  it("does not reorder effects, drop comments or duplicate work", async () => {
    for (const [body, selection] of [
      ["return x > 0 && ^^^x * 2 > 3", "x * 2"],
      ["return x + ^^^x * 2", "x * 2"],
      ["return ^^^x * 2", "x *"],
      ["val ^^^a = /* keep */ x + 1\n  return a", "a"],
      ["val ^^^a = x + 1 // keep\n  return a", "a"],
      ["val ^^^a = x + 1\n  return a + a", "a"],
      ["val ^^^a = x + 1\n  log(x)\n  return a", "a"]
    ] as const) {
      const { actions } = await select("fun f(x: number) {\n  " + body + "\n}", selection);
      expect(actions).toEqual([]);
    }
  });
});
