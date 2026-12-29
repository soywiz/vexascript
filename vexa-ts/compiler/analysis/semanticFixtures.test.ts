import { readFile, readdir } from "node:fs/promises";
import { describe, it, assert } from "../test/expect";
import { parseFile } from "../parser/parser";
import { tokenizeReader } from "../parser/tokenizer";
import { readSemanticFixtureSource, semanticFixtureRoot } from "../test/semanticFixtures";
import { Analysis } from "./Analysis";

interface ExpectedDiagnostic {
  message: string;
  line: number;
  column: number;
}

async function readExpected(filename: string): Promise<ExpectedDiagnostic[]> {
  const snapshot = await readFile(new URL(filename, semanticFixtureRoot), "utf8");
  return JSON.parse(snapshot) as ExpectedDiagnostic[];
}

describe("shared semantic diagnostics", async () => {
  const files = await readdir(semanticFixtureRoot);
  const jsxFiles = new Set(JSON.parse(await readFile(new URL("jsx.json", semanticFixtureRoot), "utf8")) as string[]);
  const names = files.filter((file) => file.endsWith(".input")).map((file) => file.slice(0, -6)).sort();
  const snapshots = new Set(files.filter((file) => file.endsWith(".expected")));
  const noDiagnostics = await readExpected("no-diagnostics.expected");
  assert.ok(names.length > 0);
  for (const name of names) {
    it(name, async () => {
      const source = await readSemanticFixtureSource(name);
      const jsx = jsxFiles.has(name);
      const program = parseFile(tokenizeReader(source, { jsx }), { jsx });
      const actual = new Analysis(program).getIssues().map((issue): ExpectedDiagnostic => ({
        message: issue.message,
        line: issue.range?.start.line ?? issue.node.firstToken?.range.start.line ?? -1,
        column: issue.range?.start.character ?? issue.node.firstToken?.range.start.column ?? -1
      }));
      const snapshot = name + ".expected";
      const expected = snapshots.has(snapshot) ? await readExpected(snapshot) : noDiagnostics;
      assert.deepEqual(actual, expected);
    });
  }
});
