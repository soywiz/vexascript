import type { CompletionItem } from "vscode-languageserver/node.js";
import { AssignmentExpression, BinaryExpression, Identifier, MemberExpression, type Program } from "compiler/syntax/ast";
import { Analysis } from "compiler/analysis/Analysis";
import { LiteralType, NamedType, UnionType, isSameType, type AnalysisType, typeToString } from "compiler/analysis/types";
import { walkAst } from "compiler/syntax/traversal";
import { CompletionItemKind } from "./completionModel";
import { containsPosition, nodeRange, rangeSize } from "./ranges";

function literalValuesFromType(type: AnalysisType, analysis: Analysis): LiteralType[] {
  if (type instanceof LiteralType) return [type];
  if (type instanceof UnionType) return type.types.flatMap((member) => literalValuesFromType(member, analysis));
  if (type instanceof NamedType) {
    const resolved = analysis.getTopLevelSymbolType(type.name);
    if (resolved && !isSameType(resolved, type)) return literalValuesFromType(resolved, analysis);
  }
  return [];
}

export function cursorIsInsideQuotedLiteral(text: string | undefined, line: number, character: number): boolean {
  const lineText = text?.split("\n")[line] ?? "";
  const beforeCursor = lineText.slice(0, character);
  const afterCursor = lineText.slice(character);
  const openQuote = /(["'])[^"']*$/u.exec(beforeCursor)?.[1];
  return Boolean(openQuote && afterCursor.includes(openQuote));
}

function buildLiteralCompletionItems(
  type: AnalysisType,
  analysis: Analysis,
  line: number,
  character: number,
  text?: string
): CompletionItem[] {
  const insideString = cursorIsInsideQuotedLiteral(text, line, character);
  const seen = new Set<string>();
  return literalValuesFromType(type, analysis).flatMap((literal) => {
    const label = String(literal.value);
    if (seen.has(label)) return [];
    seen.add(label);
    const insertText = literal.base === "string" && !insideString
      ? JSON.stringify(literal.value)
      : label;
    return [{
      label,
      kind: CompletionItemKind.Value,
      detail: `Allowed value: ${typeToString(literal)}`,
      insertText,
      sortText: `0-literal-${label}`
    }];
  });
}

export function buildAssignmentLiteralCompletionItems(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  text?: string
): CompletionItem[] {
  const position = { line, character };
  let best: AssignmentExpression | null = null;
  let bestSize = Number.POSITIVE_INFINITY;
  walkAst(ast, (node) => {
    if (!(node instanceof AssignmentExpression) || node.operator !== "=") return;
    const range = nodeRange(node);
    if (!range || !containsPosition(range, position)) return;
    const size = rangeSize(range);
    if (size <= bestSize) {
      best = node;
      bestSize = size;
    }
  });
  if (!best) return [];

  const target = (best as AssignmentExpression).left;
  const targetName = target instanceof Identifier
    ? target.name
    : target instanceof MemberExpression && target.computed !== true && target.property instanceof Identifier
      ? target.property.name
      : null;
  if (!targetName) return [];
  const targetType = analysis.getVisibleSymbolsAt(line, character)
    .find((symbol) => symbol.name === targetName)?.type;
  if (!targetType) return [];

  return buildLiteralCompletionItems(targetType, analysis, line, character, text);
}

export function buildComparisonLiteralCompletionItems(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  text?: string
): CompletionItem[] {
  const position = { line, character };
  let best: BinaryExpression | null = null;
  let bestSize = Number.POSITIVE_INFINITY;
  walkAst(ast, (node) => {
    if (!(node instanceof BinaryExpression) || !["==", "!=", "===", "!=="].includes(node.operator)) return;
    const rightRange = nodeRange(node.right);
    if (!rightRange || !containsPosition(rightRange, position)) return;
    const size = rangeSize(rightRange);
    if (size <= bestSize) {
      best = node;
      bestSize = size;
    }
  });
  if (!best) return [];
  const targetType = analysis.getExpressionType((best as BinaryExpression).left);
  if (!targetType) return [];
  return buildLiteralCompletionItems(targetType, analysis, line, character, text);
}
