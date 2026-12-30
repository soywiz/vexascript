import type { StrReader } from "compiler/utils/StrReader";
import { fail, fragment, snapshot, TokenType, type Token, type SourcePosition } from "./tokenBuffer";
import { Code, digit, identifierCode, identifierCodeAt, identifierStart, isIdentifierPart, nameEnd, readName, whitespace } from "./tokenHelpers";
import vocabulary from "./tokens.json";

// Longest operators precede their prefixes in the shared lexer vocabulary.
const operatorPrefixes: (string[] | undefined)[] = new Array(128).fill(undefined);
for (const operator of vocabulary.operators) {
  const first = operator.charCodeAt(0);
  const words = operatorPrefixes[first];
  if (words) words.push(operator);
  else operatorPrefixes[first] = [operator];
}

function symbol(reader: StrReader, c: number): string {
  const words = operatorPrefixes[c];
  if (words) {
    for (const word of words) {
      if (reader.str.startsWith(word, reader.offset)) {
        return reader.readInlineTo(reader.offset + word.length);
      }
    }
  }
  return String.fromCharCode(reader.readCode());
}

function hexValue(code: number): number {
  if (digit(code)) return code - 48;
  if (code >= 65 && code <= 70) return code - 65 + 10;
  if (code >= 97 && code <= 102) return code - 97 + 10;
  return -1;
}

function digits(
  reader: StrReader, start: SourcePosition, valid: (code: number) => boolean,
  message: string, seen: boolean, required: boolean
): void {
  let separator = false;
  while (reader.hasMore) {
    const code = reader.peekCode();
    if (valid(code)) {
      seen = true;
      separator = false;
    } else if (code === 95) {
      if (!seen || separator) fail(reader, start, message);
      separator = true;
    } else {
      break;
    }
    reader.readCode();
  }
  if ((required && !seen) || separator) fail(reader, start, message);
}

function numberSuffix(c: string): boolean {
  return c === "n" || c === "N" || c === "L" || c === "i";
}

function readNumber(reader: StrReader, start: SourcePosition): string {
  const first = reader.read();
  let baseName = "";
  let valid: ((code: number) => boolean) | undefined;
  if (first === "0") {
    switch (reader.peek()) {
      case "x": case "X":
        baseName = "hex";
        valid = c => hexValue(c) >= 0;
        break;
      case "b": case "B":
        baseName = "binary";
        valid = c => c === 48 || c === 49;
        break;
      case "o": case "O":
        baseName = "octal";
        valid = c => c >= 48 && c <= 55;
        break;
    }
  }
  const invalid = "Invalid number literal";
  if (valid) {
    reader.readCode();
    const message = "Invalid " + baseName + " number literal";
    digits(reader, start, valid, message, false, true);
    if (isIdentifierPart(identifierCode(reader)) && !numberSuffix(reader.peek())) fail(reader, start, message);
  } else {
    digits(reader, start, digit, invalid, first !== ".", first === ".");
  }
  if (reader.peek() === ".") {
    const next = identifierCodeAt(reader.str, reader.offset + 1);
    if (digit(next)) {
      reader.readCode();
      digits(reader, start, digit, invalid, false, true);
    } else if (!identifierStart(next) && next !== Code.Dot) {
      reader.readCode();
    }
  }
  if (reader.peek() === "e" || reader.peek() === "E") {
    reader.readCode();
    if (reader.peek() === "+" || reader.peek() === "-") reader.readCode();
    digits(reader, start, digit, "Invalid exponent in number literal", false, true);
  }
  if (numberSuffix(reader.peek())) reader.readCode();
  return reader.str.slice(start.offset, reader.offset);
}

function hexEscape(reader: StrReader, start: SourcePosition, width: number, message: string): number {
  let value = 0;
  for (let i = 0; i < width; i++) {
    const part = hexValue(reader.readCode());
    if (part < 0) fail(reader, start, message);
    value = value * 16 + part;
  }
  return value;
}

export function readEscape(reader: StrReader, start: SourcePosition, template: boolean): string {
  const context = template ? "template literal" : "string literal";
  if (!reader.hasMore) fail(reader, start, "Unterminated escape sequence in " + context);
  const escapeStart = template ? snapshot(reader) : start;
  const escaped = reader.read();
  switch (escaped) {
    case "n": return "\n";
    case "r": return "\r";
    case "t": return "\t";
    case "b": return "\b";
    case "f": return "\f";
    case "v": return "\v";
    case "0": return "\0";
    case "x": return String.fromCharCode(hexEscape(reader, start, 2, "Invalid hex escape sequence in " + context));
    case "u": {
      const message = "Invalid unicode escape sequence in " + context;
      if (reader.peek() !== "{") return String.fromCharCode(hexEscape(reader, start, 4, message));
      reader.readCode();
      let code = 0;
      do {
        code = code * 16 + hexEscape(reader, start, 1, message);
        if (code > 0x10ffff) fail(reader, start, message);
      } while (reader.peek() !== "}");
      reader.readCode();
      return String.fromCodePoint(code);
    }
  }
  const code = escaped.charCodeAt(0);
  if ((code >= 33 && code <= 126) || identifierStart(code)) return escaped;
  return fail(reader, escapeStart, "Unsupported escape sequence \\" + escaped + " in " + context);
}

export function quoted(reader: StrReader, start: SourcePosition, kind: TokenType): Token {
  const quote = reader.readCode();
  let segment = reader.offset;
  let value = "";
  while (reader.hasMore) {
    const c = reader.readCode();
    if (c === quote) {
      value += reader.str.slice(segment, reader.offset - 1);
      const token = fragment(reader, start, kind, value);
      token.stringQuote = quote === Code.SingleQuote ? "single" : "double";
      return token;
    }
    if (c === Code.Backslash) {
      value += reader.str.slice(segment, reader.offset - 1);
      value += readEscape(reader, start, false);
      segment = reader.offset;
    }
  }
  return fail(reader, start, "Unterminated string literal");
}

export function allowsRegExp(previous?: Token): boolean {
  if (!previous || previous.type === TokenType.END_OF_FILE) return true;
  switch (previous.type) {
    case TokenType.IDENTIFIER: return vocabulary.expressionKeywords.includes(previous.value);
    case TokenType.SYMBOL: return vocabulary.expressionSymbols.includes(previous.value);
    default: return false;
  }
}

// Both the match-arm lookahead and the actual scan stop on the same
// closing slash, line break or EOF. Only the actual scan reports errors.
function regexpEnd(source: string, start: number): number {
  let escaped = false;
  let inClass = false;
  for (let index = start + 1; index < source.length; index++) {
    const c = source[index];
    if (c === "\n" || c === "\r") return index;
    if (escaped) escaped = false;
    else if (c === "\\") escaped = true;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return index;
  }
  return source.length;
}

export function looksLikeRegularExpressionMatchArm(source: string, start: number): boolean {
  const end = regexpEnd(source, start);
  if (source[end] !== "/") return false;
  let index = nameEnd(source, end + 1, false);
  while (whitespace(source.charCodeAt(index))) index++;
  return source.startsWith("->", index);
}

function regexp(reader: StrReader, start: SourcePosition): string {
  const end = regexpEnd(reader.str, start.offset);
  if (reader.str[end] !== "/") {
    reader.skip(end + 1 - start.offset);
    return fail(reader, start, "Unterminated regular expression literal");
  }
  return reader.readInlineTo(nameEnd(reader.str, end + 1, false));
}

export function codeToken(reader: StrReader, previous: Token | undefined, vexa: boolean, c: number): Token {
  const start = snapshot(reader);
  if (identifierStart(c >= 0xd800 ? identifierCode(reader) : c)) {
    return fragment(reader, start, TokenType.IDENTIFIER, readName(reader, false));
  }
  const next = reader.str.charCodeAt(reader.offset + 1);
  if (c === Code.Slash && next !== Code.Slash && next !== Code.Star &&
      (allowsRegExp(previous) || looksLikeRegularExpressionMatchArm(reader.str, reader.offset))) {
    return fragment(reader, start, TokenType.REGEXP, regexp(reader, start));
  }
  if (c === Code.DoubleQuote || c === Code.SingleQuote) return quoted(reader, start, TokenType.STRING);
  if (vexa && c === Code.Hash && (next === Code.DoubleQuote || next === Code.SingleQuote)) {
    reader.readCode();
    return quoted(reader, start, TokenType.CHARACTER);
  }
  if (digit(c) || (c === Code.Dot && digit(next))) {
    return fragment(reader, start, TokenType.NUMBER, readNumber(reader, start));
  }
  // A topic ends an operand, so the slash following it starts division.
  const value = symbol(reader, c);
  const topic = value === "%" && vexa && allowsRegExp(previous);
  return fragment(reader, start, topic ? TokenType.TOPIC : TokenType.SYMBOL, value);
}
