import type { StringLiteralQuote } from "compiler/lexer/tokenizer";
import type { CompletionItem } from "vscode-languageserver/node.js";
import { StringLiteral, type Node } from "compiler/syntax/ast";
import type { Analysis } from "compiler/analysis/Analysis";
import { type LiteralContext, literalTypes } from "compiler/analysis/literalCompletions";
import { typeToString } from "compiler/analysis/types";
import { CompletionItemKind } from "./completionModel";
import { containsPosition, nodeRange, rangeSize, type Position } from "./ranges";

export function literalQuoteAt(value: Node, position: Position): StringLiteralQuote | undefined {
  if (!(value instanceof StringLiteral)) return undefined;
  const range = nodeRange(value);
  if (!range || !containsPosition(range, position)) return undefined;
  if (position.line === range.start.line && position.character <= range.start.character) return undefined;
  if (position.line === range.end.line && position.character >= range.end.character) return undefined;
  return value.firstToken?.stringQuote;
}

export function quotedLiteralContent(insert: string, quote: StringLiteralQuote): string {
  const content = insert.slice(1, -1);
  return quote === "single" ? content.replace(/'/g, "\\'") : content;
}

export function buildLiteralCompletionItems(
  analysis: Analysis,
  position: Position
): { items: CompletionItem[]; quoted: boolean } {
  let best: LiteralContext | undefined;
  let bestSize = Infinity;
  for (const context of analysis.literalContexts) {
    const range = nodeRange(context.value);
    if (!range || !containsPosition(range, position)) continue;
    const size = rangeSize(range);
    if (size <= bestSize) {
      best = context;
      bestSize = size;
    }
  }

  const items: CompletionItem[] = [];
  if (!best) return { items, quoted: false };
  const quote = literalQuoteAt(best.value, position);
  for (const literal of literalTypes(best.type)) {
    if (quote && literal.base !== "string") continue;
    const label = String(literal.value);
    const insert = typeToString(literal);
    items.push({
      label,
      kind: CompletionItemKind.Value,
      detail: `Allowed value: ${insert}`,
      insertText: quote ? quotedLiteralContent(insert, quote) : insert,
      sortText: `0-literal-${label}`
    });
  }
  return { items, quoted: !!quote };
}
