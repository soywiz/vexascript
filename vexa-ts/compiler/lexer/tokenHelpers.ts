import type { StrReader } from "compiler/utils/StrReader";
import { fail, snapshot, SourceRange, TokenComment, TokenCommentKind, TokenType, type Token } from "./tokenBuffer";

/** Returns true when the token represents the end-of-file sentinel. */
export function isEofToken(token?: Token): boolean {
  return token?.type === TokenType.END_OF_FILE;
}

/**
 * Returns true when token `b` starts on a later line than token `a` ends,
 * indicating a physical line break between the two tokens.
 */
export function hasLineBreakBetween(a: Token | undefined, b: Token | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.range.end.line < b.range.start.line;
}

/**
 * Converts a token to its type-annotation text representation. String
 * tokens are JSON-escaped; all other tokens use their raw value.
 */
export function typeTokenText(token: Token): string {
  if (token.type === TokenType.STRING) {
    return JSON.stringify(token.value);
  }
  return token.value;
}

/**
 * Returns true when the token value looks like it could begin a new
 * statement or declaration — used for error recovery heuristics.
 */
export function isLikelyStatementStart(token: Token | undefined): boolean {
  if (!token) {
    return false;
  }
  if (token.type === TokenType.SYMBOL && (token.value === "}" || token.value === "{")) {
    return true;
  }
  if (token.type !== TokenType.IDENTIFIER) {
    return false;
  }
  return (
    token.value === "let" ||
    token.value === "var" ||
    token.value === "val" ||
    token.value === "const" ||
    token.value === "fun" ||
    token.value === "fn" ||
    token.value === "func" ||
    token.value === "function" ||
    token.value === "enum" ||
    token.value === "declare" ||
    token.value === "export" ||
    token.value === "class" ||
    token.value === "if" ||
    token.value === "for" ||
    token.value === "while" ||
    token.value === "with" ||
    token.value === "do" ||
    token.value === "switch" ||
    token.value === "try" ||
    token.value === "catch" ||
    token.value === "finally" ||
    token.value === "defer" ||
    token.value === "return" ||
    token.value === "throw" ||
    token.value === "break" ||
    token.value === "continue" ||
    token.value === "debugger" ||
    token.value === "case" ||
    token.value === "default"
  );
}

/** Returns true when the string is a recognized class member modifier keyword. */
export function isClassMemberModifier(value: string): boolean {
  return (
    value === "override" ||
    value === "public" ||
    value === "private" ||
    value === "protected" ||
    value === "readonly" ||
    value === "static" ||
    value === "abstract" ||
    value === "declare" ||
    value === "async" ||
    value === "sync"
  );
}

export const enum Code {
  DoubleQuote = 34, Hash = 35, SingleQuote = 39, Star = 42, Minus = 45, Dot = 46, Slash = 47,
  Less = 60, Greater = 62, Backslash = 92, Backtick = 96
}

export function whitespace(code: number): boolean {
  return code === 32 || code === 10 || code === 13 || code === 9;
}

export function digit(code: number): boolean {
  return code >= 48 && code <= 57;
}

// Distinguish starts (2), continuation-only digits (1), and punctuation (0).
const asciiIdentifiers = new Uint8Array(128);
asciiIdentifiers.fill(2, 65, 91);
asciiIdentifiers.fill(2, 97, 123);
asciiIdentifiers.fill(1, 48, 58);
asciiIdentifiers[36] = asciiIdentifiers[95] = 2;

export function identifierStart(code: number): boolean {
  if (code < 128) return asciiIdentifiers[code] === 2;
  return code >= 128 && /\p{ID_Start}/u.test(String.fromCodePoint(code));
}

export function isIdentifierPart(code: number): boolean {
  if (code < 128) return !!asciiIdentifiers[code];
  return code === 0x200c || code === 0x200d ||
    (code >= 128 && /\p{ID_Continue}/u.test(String.fromCodePoint(code)));
}

// Classify a complete code point while retaining UTF-16 offsets for the LSP.
export function identifierCodeAt(text: string, offset: number): number {
  const code = text.charCodeAt(offset);
  return code >= 0xd800 && code <= 0xdbff ? text.codePointAt(offset) ?? code : code;
}

export function identifierCode(reader: StrReader): number {
  return identifierCodeAt(reader.str, reader.offset);
}

export function nameEnd(text: string, index: number, jsx: boolean): number {
  while (index < text.length) {
    const code = identifierCodeAt(text, index);
    if (!isIdentifierPart(code) && !(jsx && code === Code.Minus)) break;
    index += code > 0xffff ? 2 : 1;
  }
  return index;
}

export function readName(reader: StrReader, jsx: boolean): string {
  return reader.readInlineTo(nameEnd(reader.str, reader.offset, jsx));
}

export function skipTrivia(reader: StrReader, pending: TokenComment[], first: number): boolean {
  if (first > Code.Slash) return false;
  if (whitespace(first)) {
    do {
      reader.readCode();
    } while (whitespace(reader.peekCode()));
    return true;
  }
  if (first !== Code.Slash && !(first === Code.Hash && reader.offset === 0 && reader.str.startsWith("#!"))) return false;
  return comment(reader, pending);
}

function comment(reader: StrReader, pending: TokenComment[]): boolean {
  const offset = reader.offset;
  const next = reader.str.charAt(offset + 1);
  const start = snapshot(reader);
  let kind = TokenCommentKind.LINE;
  if (reader.peek() === "#" || next === "/") {
    while (reader.hasMore && reader.peekCode() !== 10) reader.readCode();
  } else if (next === "*") {
    kind = TokenCommentKind.BLOCK;
    reader.skip(2);
    const end = reader.str.indexOf("*/", reader.offset);
    if (end < 0) {
      reader.skip(reader.length - reader.offset);
      fail(reader, start, "Unterminated block comment");
    }
    reader.skip(end + 2 - reader.offset);
  } else {
    return false;
  }
  pending.push(new TokenComment(kind, reader.str.slice(offset, reader.offset), new SourceRange(start, snapshot(reader))));
  return true;
}
