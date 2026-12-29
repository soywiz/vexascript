import { Identifier } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type { CodeLens } from "vscode-languageserver/node.js";
import type { Analysis } from "compiler/analysis/Analysis";
import { nodeRange } from "./ranges";

export function createReferenceCodeLenses(ast: Program, analysis: Analysis, uri: string): CodeLens[] {
  const lenses: CodeLens[] = [];
  for (const statement of ast.body) {
    if (!("name" in statement) || !(statement.name instanceof Identifier) || !statement.name.name) continue;
    const range = nodeRange(statement.name);
    if (!range) continue;
    const references = analysis.getReferenceRangesAt(range.start.line, range.start.character, false);
    lenses.push({
      range,
      command: {
        title: `${references.length} reference${references.length === 1 ? "" : "s"}`,
        command: "vexa.showReferences",
        arguments: [uri, range.start, references.map((range) => ({ uri, range }))]
      }
    });
  }
  return lenses;
}
