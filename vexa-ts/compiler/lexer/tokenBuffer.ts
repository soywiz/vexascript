import type { StrReader } from "compiler/utils/StrReader";

export class SourcePosition {
  constructor(
    public offset: number,
    public line: number,
    public column: number
  ) {}
}

export class SourceRange {
  constructor(
    public start: SourcePosition,
    public end: SourcePosition
  ) {}
}

export const enum TokenType {
  IDENTIFIER,
  NUMBER,
  STRING,
  CHARACTER,
  REGEXP,
  SYMBOL,
  JSX_TEXT,
  END_OF_FILE,
  TOPIC
}

const TOKEN_TYPE_NAMES = ["identifier", "number", "string", "character", "regexp", "symbol", "jsxText", "eof", "topic"] as const;

export function tokenTypeName(type: TokenType): string {
  return TOKEN_TYPE_NAMES[type];
}

export const enum TokenCommentKind {
  LINE,
  BLOCK
}

export class Token {
  declare template?: TemplateTokenData;

  constructor(
    public type: TokenType,
    public value: string,
    public index: number,
    public range: SourceRange,
    public leadingComments?: TokenComment[],
    public stringQuote?: StringLiteralQuote
  ) {}
}

interface TemplateTokenData {
  parts: string[];
  argumentOffsets: number[];
  endOffset: number;
}

export type StringLiteralQuote = "single" | "double";

export class TokenComment {
  constructor(
    public kind: TokenCommentKind,
    public value: string,
    public range: SourceRange
  ) {}
}

export class TokenizeError extends Error {
  range: SourceRange;

  constructor(message: string, range: SourceRange) {
    super(message);
    this.name = "TokenizeError";
    this.range = range;
  }
}

export function snapshot(reader: StrReader): SourcePosition {
  return new SourcePosition(reader.offset, reader.line, reader.column);
}

export function fragment(reader: StrReader, start: SourcePosition, type: TokenType, value: string): Token {
  return new Token(type, value, -1, new SourceRange(start, snapshot(reader)));
}

export function fail(reader: StrReader, start: SourcePosition, message: string): never {
  throw new TokenizeError(message, new SourceRange(start, snapshot(reader)));
}

// Streaming reference scans only retain the previous fragment. Both paths
// attach pending trivia before handing off a token, including at EOF.
export class TokenBuffer {
  readonly tokens: Token[] = [];
  previous: Token | undefined;
  pending: TokenComment[] = [];

  constructor(private readonly visit?: (token: Token) => void) {}

  private index = 0;

  push(entry: Token): void {
    if (this.pending.length) {
      entry.leadingComments = this.pending;
      this.pending = [];
    }
    entry.index = this.index++;
    this.previous = entry;
    if (this.visit) this.visit(entry);
    else this.tokens.push(entry);
  }
}
