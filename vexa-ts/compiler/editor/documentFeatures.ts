import { NodeKind } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type { DocumentHighlight, FoldingRange, LinkedEditingRanges, Position, Range, SelectionRange } from "vscode-languageserver/node.js";
import type { Analysis } from "compiler/analysis/Analysis";
import { walkAst } from "compiler/syntax/traversal";
import { containsPosition, nodeRange, rangeSize } from "./ranges";
import type { TokenComment } from "compiler/lexer/tokenizer";
import { collectReferenceRanges } from "./references";

const DocumentHighlightKind = {
  Text: 1,
  Read: 2,
  Write: 3
} as const;

const FoldingRangeKind = {
  Comment: "comment",
  Imports: "imports",
  Region: "region"
} as const;

const foldableNodeKinds = new Set([
  NodeKind.ArrayLiteral,
  NodeKind.BlockStatement,
  NodeKind.ClassStatement,
  NodeKind.InterfaceStatement,
  NodeKind.JsxElement,
  NodeKind.JsxFragment,
  NodeKind.ObjectLiteral,
  NodeKind.SwitchStatement
]);

export function createDocumentHighlights(
  analysis: Analysis,
  line: number,
  character: number,
  program?: Program
): DocumentHighlight[] {
  const ranges = collectReferenceRanges(analysis, line, character, true, program);
  return ranges.map((range) => ({
    range,
    // VS Code briefly paints provisional selection highlights while this
    // request is pending. Its regular Read decoration can then become
    // effectively invisible in low-contrast themes, which looks like the
    // references were cleared. Use the strong occurrence style for the whole
    // semantic reference set so every resolved occurrence stays visible.
    kind: DocumentHighlightKind.Write
  }));
}

export function createLinkedEditingRanges(
  analysis: Analysis,
  line: number,
  character: number,
  program?: Program
): LinkedEditingRanges | null {
  const ranges = collectReferenceRanges(analysis, line, character, true, program);
  return ranges.length > 1 ? { ranges, wordPattern: "[A-Za-z_][A-Za-z0-9_]*" } : null;
}

function commentFoldingRange(comment: TokenComment): FoldingRange | null {
  if (comment.range.start.line >= comment.range.end.line) {
    return null;
  }
  return {
    startLine: comment.range.start.line,
    startCharacter: comment.range.start.column,
    endLine: comment.range.end.line,
    endCharacter: comment.range.end.column,
    kind: FoldingRangeKind.Comment
  };
}

export function createFoldingRanges(ast: Program): FoldingRange[] {
  const ranges: FoldingRange[] = [];
  const seenComments = new Set<TokenComment>();
  walkAst(ast, (node) => {
    const range = nodeRange(node);
    if (range && range.start.line < range.end.line && foldableNodeKinds.has(node.kind)) {
      ranges.push({
        startLine: range.start.line,
        startCharacter: range.start.character,
        endLine: range.end.line,
        endCharacter: range.end.character,
        kind: FoldingRangeKind.Region
      });
    }
    for (const comment of node.firstToken?.leadingComments ?? []) {
      if (seenComments.has(comment)) continue;
      seenComments.add(comment);
      const commentRange = commentFoldingRange(comment);
      if (commentRange) ranges.push(commentRange);
    }
  });
  return ranges;
}

export function createSelectionRanges(ast: Program, positions: Position[]): SelectionRange[] {
  return positions.map((point) => {
    const containing: Range[] = [];
    walkAst(ast, (node) => {
      const range = nodeRange(node);
      if (range && containsPosition(range, point)) containing.push(range);
    });
    containing.sort((left, right) => rangeSize(left) - rangeSize(right));
    const unique = containing.filter((range, index) => index === 0 || JSON.stringify(range) !== JSON.stringify(containing[index - 1]));
    let parent: SelectionRange | undefined;
    for (let index = unique.length - 1; index >= 0; index -= 1) {
      parent = parent ? { range: unique[index]!, parent } : { range: unique[index]! };
    }
    return parent ?? { range: { start: point, end: point } };
  });
}
