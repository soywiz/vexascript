import { parseFile } from "../syntax/parser";
import { tokenize as tokenizeSource, tokenizeReader, type Token } from "../lexer/tokenizer";
import { formatSource } from "../formatting/formatter";

export function tokenize(source: string): Token[] {
  return tokenizeSource(source);
}

export function toAstPreview(source: string) {
  return parseFile(tokenizeReader(source));
}

export function format(source: string): string {
  return formatSource(source);
}
