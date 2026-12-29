import type { CompletionItem } from "vscode-languageserver/node.js";
import { Analysis } from "compiler/analysis/Analysis";
import { CompletionItemKind, matchesCompletionPrefix, symbolDetail, symbolKindToCompletionKind } from "./completionModel";

export function jsxTagPrefixAtPosition(text: string | undefined, line: number, character: number): string | null {
  const linePrefix = text?.split("\n")[line]?.slice(0, character);
  if (linePrefix === undefined) {
    return null;
  }
  const match = /<([A-Za-z_][A-Za-z0-9_.-]*)?$/u.exec(linePrefix);
  return match ? (match[1] ?? "") : null;
}

export function recoverSourceForJsxTagCompletion(text: string): string | null {
  const lines = text.split("\n");
  let recovered = false;
  const result = lines.map((line) => {
    const match = /<([A-Za-z_][A-Za-z0-9_.-]*)?\s*$/u.exec(line);
    if (!match) {
      return line;
    }
    recovered = true;
    const tag = match[1] ?? "div";
    return `${line.slice(0, match.index)}<${tag} />`;
  });
  return recovered ? result.join("\n") : null;
}

export function buildJsxTagCompletionItems(analysis: Analysis, line: number, character: number, prefix: string): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const textEditRange = {
    start: { line, character: character - prefix.length },
    end: { line, character }
  };
  for (const [tagName, symbol] of analysis.getJsxIntrinsicElementSymbols()) {
    if (!matchesCompletionPrefix(tagName, prefix) || seen.has(tagName)) {
      continue;
    }
    seen.add(tagName);
    items.push({
      label: tagName,
      kind: CompletionItemKind.Value,
      detail: `Intrinsic JSX element: ${symbol.valueType}`,
      textEdit: { range: textEditRange, newText: tagName },
      sortText: `0-${tagName}`
    });
  }
  for (const symbol of analysis.getVisibleSymbolsAt(line, character)) {
    if (
      symbolKindToCompletionKind(symbol) !== CompletionItemKind.Function ||
      !/^[A-Z]/u.test(symbol.name) ||
      !matchesCompletionPrefix(symbol.name, prefix) ||
      seen.has(symbol.name)
    ) {
      continue;
    }
    seen.add(symbol.name);
    items.push({
      label: symbol.name,
      kind: CompletionItemKind.Function,
      detail: symbolDetail(symbol),
      textEdit: { range: textEditRange, newText: symbol.name },
      sortText: `1-${symbol.name}`
    });
  }
  return items;
}
