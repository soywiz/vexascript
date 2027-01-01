import { parseSource } from "../parse";
import type { Statement } from "../syntax/ast";
import source from "./test-declarations.txt?text";

let declarations: Statement[] | undefined;

export function testTypeDeclarations(): Statement[] {
  if (!declarations) {
    const parsed = parseSource(source);
    if (!parsed.ast || parsed.parserIssues.length) throw new Error("Invalid embedded test declarations");
    declarations = parsed.ast.body;
  }
  return declarations;
}
