import type { StrReader } from "compiler/utils/StrReader";
import { allowsRegExp, codeToken, readEscape } from "./literals";
import {
  fail, fragment, snapshot, SourceRange, Token, TokenType,
  type SourcePosition, type TokenComment
} from "./tokenBuffer";
import { identifierCode, identifierStart, readName, skipTrivia } from "./tokenHelpers";

function syntheticSymbol(value: string, at: SourcePosition): Token {
  return new Token(TokenType.SYMBOL, value, -1, new SourceRange(at, at));
}

// Preserve the raw segments for tags while exposing ordinary templates as
// concatenations. Only braced interpolations split the raw segments.
export function template(reader: StrReader, previous: Token | undefined, vexa: boolean): Token[] {
  const allowShorthand = vexa && allowsRegExp(previous);
  const start = snapshot(reader);
  reader.readCode();
  let literalStart = snapshot(reader);
  let rawStart = reader.offset;
  let segment = reader.offset;
  let value = "";
  const parts: string[] = [];
  const argumentOffsets: number[] = [];
  const fragments: Token[] = [];

  function pushPlus(at: SourcePosition): void {
    if (fragments.length) fragments.push(syntheticSymbol("+", at));
  }

  while (reader.hasMore) {
    const ch = reader.peek();
    if (ch !== "`" && ch !== "\\" && ch !== "$") {
      reader.readCode();
      continue;
    }
    const charStart = snapshot(reader);
    reader.readCode();
    if (ch === "`") {
      value += reader.str.slice(segment, charStart.offset);
      parts.push(reader.str.slice(rawStart, charStart.offset));
      if (!fragments.length && !value) {
        fragments.push(fragment(reader, start, TokenType.STRING, ""));
      } else {
        pushPlus(charStart);
        fragments.push(new Token(TokenType.STRING, value, -1, new SourceRange(literalStart, charStart)));
      }
      Object.defineProperty(fragments[0]!, "template", { value: { parts, argumentOffsets, endOffset: reader.offset } });
      return fragments;
    }
    if (ch === "\\") {
      value += reader.str.slice(segment, charStart.offset);
      value += readEscape(reader, start, true);
      segment = reader.offset;
      continue;
    }

    const braced = reader.peek() === "{";
    if (!braced && (!allowShorthand || !identifierStart(identifierCode(reader)))) continue;
    value += reader.str.slice(segment, charStart.offset);
    if (value.length || !fragments.length) {
      pushPlus(charStart);
      fragments.push(new Token(TokenType.STRING, value, -1, new SourceRange(literalStart, charStart)));
    }
    value = "";
    if (braced) {
      parts.push(reader.str.slice(rawStart, charStart.offset));
      const open = snapshot(reader);
      argumentOffsets.push(open.offset);
      reader.readCode();
      pushPlus(open);
      fragments.push(syntheticSymbol("(", open));
      templateExpression(reader, fragments, start, vexa);
      rawStart = reader.offset;
    } else {
      const identifierStart = snapshot(reader);
      pushPlus(charStart);
      fragments.push(syntheticSymbol("(", charStart));
      fragments.push(fragment(reader, identifierStart, TokenType.IDENTIFIER, readName(reader, false)));
    }
    literalStart = snapshot(reader);
    fragments.push(syntheticSymbol(")", literalStart));
    segment = reader.offset;
  }
  return fail(reader, start, "Unterminated template literal");
}

function templateExpression(reader: StrReader, fragments: Token[], start: SourcePosition, vexa: boolean): void {
  let depth = 1;
  let comments: TokenComment[] = [];
  while (reader.hasMore) {
    const code = reader.peekCode();
    if (skipTrivia(reader, comments, code)) continue;
    const previous = fragments[fragments.length - 1];
    const c = reader.peek();
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) {
      reader.readCode();
      return;
    }
    if (c === "`") {
      const nested = template(reader, previous, vexa);
      if (comments.length) nested[0]!.leadingComments = comments;
      for (const token of nested) fragments.push(token);
    } else {
      const token = codeToken(reader, previous, vexa, code);
      if (comments.length) token.leadingComments = comments;
      fragments.push(token);
    }
    if (comments.length) comments = [];
  }
  fail(reader, start, "Unterminated template interpolation");
}
