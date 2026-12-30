import { Identifier } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import { parseConditionalTypeText, parseMappedTypeMemberText } from "./typeNames";

interface DiagnosticPosition {
  line: number;
  character: number;
}

function advanceSourcePosition(
  startLine: number,
  startCharacter: number,
  value: string
): DiagnosticPosition {
  let line = startLine;
  let character = startCharacter;
  for (const ch of value) {
    if (ch === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
  }
  return { line, character };
}

export function rangeWithinNodeText(
  node: Node,
  text: string
): { start: { line: number; character: number }; end: { line: number; character: number } } | undefined {
  if (!(node instanceof Identifier) || !node.firstToken) {
    return undefined;
  }

  const sourceText = (node as Identifier).name;
  const matchIndex = sourceText.indexOf(text);
  if (matchIndex < 0) {
    return undefined;
  }

  const rangeStart = advanceSourcePosition(
    node.firstToken.range.start.line,
    node.firstToken.range.start.column,
    sourceText.slice(0, matchIndex)
  );
  const rangeEnd = advanceSourcePosition(rangeStart.line, rangeStart.character, text);
  return {
    start: { line: rangeStart.line, character: rangeStart.character },
    end: { line: rangeEnd.line, character: rangeEnd.character }
  };
}

export function isDeferredAdvancedTypeName(typeName: string): boolean {
  const trimmedTypeName = typeName.trim();
  const isMappedObjectType = trimmedTypeName.startsWith("{") &&
    trimmedTypeName.endsWith("}") &&
    parseMappedTypeMemberText(
      trimmedTypeName.slice(1, -1).trim().replace(/;$/, "").trim()
    ) !== null;
  return (
    typeName.startsWith("infer ") ||
    isMappedObjectType ||
    parseConditionalTypeText(typeName) !== null
  );
}
