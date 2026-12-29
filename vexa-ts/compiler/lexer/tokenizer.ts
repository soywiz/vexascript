import { StrReader } from "compiler/utils/StrReader";
import { ListReader } from "compiler/utils/ListReader";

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

const CODE_SPACE = 32; // " "
const CODE_BANG = 33; // !
const CODE_DOUBLE_QUOTE = 34; // "
const CODE_HASH = 35; // #
const CODE_DOLLAR = 36; // $
const CODE_E_UPPER = 69; // E
const CODE_PERCENT = 37; // %
const CODE_AMPERSAND = 38; // &
const CODE_SINGLE_QUOTE = 39; // '
const CODE_STAR = 42; // *
const CODE_PLUS = 43; // +
const CODE_COLON = 58; // :
const CODE_MINUS = 45; // -
const CODE_DOT = 46; // .
const CODE_SLASH = 47; // /
const CODE_ZERO = 48; // 0
const CODE_NINE = 57; // 9
const CODE_LT = 60; // <
const CODE_EQUALS = 61; // =
const CODE_GT = 62; // >
const CODE_QUESTION = 63; // ?
const CODE_A_UPPER = 65; // A
const CODE_B_UPPER = 66; // B
const CODE_F_UPPER = 70; // F
const CODE_L_UPPER = 76; // L
const CODE_N_UPPER = 78; // N
const CODE_O_UPPER = 79; // O
const CODE_X_UPPER = 88; // X
const CODE_Z_UPPER = 90; // Z
const CODE_LBRACKET = 91; // [
const CODE_BACKSLASH = 92; // \
const CODE_RBRACKET = 93; // ]
const CODE_CARET = 94; // ^
const CODE_UNDERSCORE = 95; // _
const CODE_BACKTICK = 96; // `
const CODE_A_LOWER = 97; // a
const CODE_B_LOWER = 98; // b
const CODE_E_LOWER = 101; // e
const CODE_F_LOWER = 102; // f
const CODE_I_LOWER = 105; // i
const CODE_N_LOWER = 110; // n
const CODE_O_LOWER = 111; // o
const CODE_R_LOWER = 114; // r
const CODE_T_LOWER = 116; // t
const CODE_U_LOWER = 117; // u
const CODE_X_LOWER = 120; // x
const CODE_Z_LOWER = 122; // z
const CODE_PIPE = 124; // |
const CODE_LBRACE = 123; // {
const CODE_RBRACE = 125; // }

function snapshot(reader: StrReader): SourcePosition {
  return new SourcePosition(reader.offset, reader.line, reader.column);
}

function sourceRange(start: SourcePosition, end: SourcePosition): SourceRange {
  return new SourceRange(start, end);
}

function advanceCode(reader: StrReader): number {
  return reader.readCode();
}

function isWhitespaceCode(code: number): boolean {
  return code === CODE_SPACE || code === 10 || code === 13 || code === 9;
}

function isDigitCode(code: number): boolean {
  return code >= CODE_ZERO && code <= CODE_NINE;
}

function isIdentifierStartCode(code: number): boolean {
  return (
    code === CODE_DOLLAR ||
    code === CODE_UNDERSCORE ||
    (code >= CODE_A_UPPER && code <= CODE_Z_UPPER) ||
    (code >= CODE_A_LOWER && code <= CODE_Z_LOWER) ||
    (code >= 128 && /\p{ID_Start}/u.test(String.fromCodePoint(code)))
  );
}

function isIdentifierPartCode(code: number): boolean {
  if (code < 128) return isIdentifierStartCode(code) || isDigitCode(code);
  return code === 0x200c || code === 0x200d ||
    (code >= 128 && /\p{ID_Continue}/u.test(String.fromCodePoint(code)));
}

function isTrailingDecimalPointFollower(code: number): boolean {
  return Number.isNaN(code)
    || (!isDigitCode(code) && !isIdentifierStartCode(code) && code !== CODE_DOT);
}

function isHexDigitCode(code: number): boolean {
  return (
    (code >= CODE_ZERO && code <= CODE_NINE) ||
    (code >= CODE_A_UPPER && code <= CODE_F_UPPER) ||
    (code >= CODE_A_LOWER && code <= CODE_F_LOWER)
  );
}

function peekNextCode(reader: StrReader): number {
  return reader.str.charCodeAt(reader.offset + 1);
}

function readLineComment(reader: StrReader): TokenComment {
  const start = snapshot(reader);
  const startOffset = reader.offset;
  advanceCode(reader);
  advanceCode(reader);

  while (reader.hasMore) {
    if (reader.peekCode() === 10) {
      const end = snapshot(reader);
      return new TokenComment(TokenCommentKind.LINE, reader.str.slice(startOffset, reader.offset), sourceRange(start, end));
    }
    advanceCode(reader);
  }

  const end = snapshot(reader);
  return new TokenComment(TokenCommentKind.LINE, reader.str.slice(startOffset, reader.offset), sourceRange(start, end));
}

function readShebangLine(reader: StrReader): TokenComment | null {
  if (reader.offset !== 0 || reader.peekCode() !== CODE_HASH || peekNextCode(reader) !== CODE_BANG) {
    return null;
  }

  const start = snapshot(reader);
  const startOffset = reader.offset;
  while (reader.hasMore) {
    if (reader.peekCode() === 10) {
      const end = snapshot(reader);
      return new TokenComment(TokenCommentKind.LINE, reader.str.slice(startOffset, reader.offset), sourceRange(start, end));
    }
    advanceCode(reader);
  }

  const end = snapshot(reader);
  return new TokenComment(TokenCommentKind.LINE, reader.str.slice(startOffset, reader.offset), sourceRange(start, end));
}

function readBlockComment(reader: StrReader, start: SourcePosition): TokenComment {
  const startOffset = reader.offset;
  advanceCode(reader);
  advanceCode(reader);

  while (reader.hasMore) {
    const code = reader.peekCode();
    const nextCode = peekNextCode(reader);
    if (code === CODE_STAR && nextCode === CODE_SLASH) {
      advanceCode(reader);
      advanceCode(reader);
      const end = snapshot(reader);
      return new TokenComment(TokenCommentKind.BLOCK, reader.str.slice(startOffset, reader.offset), sourceRange(start, end));
    }
    advanceCode(reader);
  }

  throw new TokenizeError("Unterminated block comment", sourceRange(start, snapshot(reader)));
}

function readComment(reader: StrReader): TokenComment | null {
  if (!reader.hasMore || reader.peekCode() !== CODE_SLASH) {
    return null;
  }

  const nextCode = peekNextCode(reader);
  if (nextCode === CODE_SLASH) {
    return readLineComment(reader);
  }
  if (nextCode === CODE_STAR) {
    return readBlockComment(reader, snapshot(reader));
  }

  return null;
}

export type ScannedToken = Token | TokenFragment;

function tokenAllowsRegExpLiteral(previousToken: ScannedToken | undefined): boolean {
  if (!previousToken) {
    return true;
  }
  if (previousToken.type === TokenType.END_OF_FILE) {
    return true;
  }
  if (previousToken.type === TokenType.IDENTIFIER) {
    switch (previousToken.value) {
      case "return":
      case "throw":
      case "case":
      case "delete":
      case "void":
      case "typeof":
      case "await":
      case "yield":
      case "in":
      case "instanceof":
      case "is":
      case "new":
      case "default":
      case "else":
      case "do":
      case "when":
        return true;
      default:
        return false;
    }
  }
  if (previousToken.type === TokenType.SYMBOL) {
    switch (previousToken.value) {
      case "(":
      case "{":
      case "[":
      case ",":
      case ";":
      case ":":
      case "=":
      case "+=":
      case "-=":
      case "**=":
      case "*=":
      case "/=":
      case "%=":
      case "<<=":
      case ">>=":
      case ">>>=":
      case "&=":
      case "^=":
      case "|=":
      case "&&=":
      case "||=":
      case "??=":
      case "?":
      case "=>":
      case "->":
      case "|>":
      case "||":
      case "&&":
      case "??":
      case "|":
      case "^":
      case "&":
      case "==":
      case "!=":
      case "===":
      case "!==":
      case "<":
      case ">":
      case "<=":
      case ">=":
      case "<=>":
      case "+":
      case "-":
      case "*":
      case "/":
      case "\\":
      case "%":
      case "**":
      case "!":
      case "~":
      case "...":
        return true;
      default:
        return false;
    }
  }
  return false;
}

export function looksLikeRegularExpressionMatchArm(source: string, start: number): boolean {
  let offset = start + 1;
  let escaped = false;
  let inCharacterClass = false;
  while (offset < source.length) {
    const code = source.charCodeAt(offset);
    if (code === 10 || code === 13) return false;
    if (escaped) {
      escaped = false;
    } else if (code === CODE_BACKSLASH) {
      escaped = true;
    } else if (code === CODE_LBRACKET) {
      inCharacterClass = true;
    } else if (code === CODE_RBRACKET) {
      inCharacterClass = false;
    } else if (code === CODE_SLASH && !inCharacterClass) {
      offset += 1;
      while (offset < source.length && isIdentifierPartCode(source.charCodeAt(offset))) offset += 1;
      while (offset < source.length && isWhitespaceCode(source.charCodeAt(offset))) offset += 1;
      return source.startsWith("->", offset);
    }
    offset += 1;
  }
  return false;
}

function readRegExpLiteral(reader: StrReader, start: SourcePosition): string {
  const startOffset = reader.offset;
  advanceCode(reader);
  let inCharacterClass = false;
  let escaped = false;
  let bodyLength = 0;

  while (reader.hasMore) {
    const code = advanceCode(reader);
    if (code === 10 || code === 13) {
      throw new TokenizeError("Unterminated regular expression literal", sourceRange(start, snapshot(reader)));
    }

    if (escaped) {
      escaped = false;
      bodyLength += 1;
      continue;
    }

    if (code === CODE_BACKSLASH) {
      escaped = true;
      bodyLength += 1;
      continue;
    }

    if (code === 91) {
      inCharacterClass = true;
      bodyLength += 1;
      continue;
    }

    if (code === 93) {
      inCharacterClass = false;
      bodyLength += 1;
      continue;
    }

    if (code === CODE_SLASH && !inCharacterClass) {
      if (bodyLength === 0) {
        throw new TokenizeError("Empty regular expression literal", sourceRange(start, snapshot(reader)));
      }
      while (reader.hasMore && isIdentifierPartCode(reader.peekCode())) {
        advanceCode(reader);
      }
      return reader.str.slice(startOffset, reader.offset);
    }

    bodyLength += 1;
  }

  throw new TokenizeError("Unterminated regular expression literal", sourceRange(start, snapshot(reader)));
}

// Classify a complete code point while retaining UTF-16 source positions.
function identifierCode(reader: StrReader): number {
  const code = reader.peekCode();
  return code >= 0xd800 && code <= 0xdbff ? reader.str.codePointAt(reader.offset) ?? code : code;
}

function readIdentifier(reader: StrReader): string {
  const start = reader.offset;
  while (reader.hasMore) {
    const code = identifierCode(reader);
    if (!isIdentifierPartCode(code)) break;
    advanceCode(reader);
    if (code > 0xffff) advanceCode(reader);
  }
  return reader.str.slice(start, reader.offset);
}

function isBinaryDigitCode(code: number): boolean {
  return code === CODE_ZERO || code === 49;
}

function isOctalDigitCode(code: number): boolean {
  return code >= CODE_ZERO && code <= 55;
}

function readDigitRun(
  reader: StrReader,
  startPosition: SourcePosition,
  isValidDigit: (code: number) => boolean,
  message: string,
  requireDigit: boolean = false,
  initialSawDigit: boolean = false
): void {
  let sawDigit = initialSawDigit;
  let previousWasSeparator = false;

  while (reader.hasMore) {
    const code = reader.peekCode();
    if (isValidDigit(code)) {
      sawDigit = true;
      previousWasSeparator = false;
      advanceCode(reader);
      continue;
    }
    if (code === CODE_UNDERSCORE) {
      if (!sawDigit || previousWasSeparator) {
        throw new TokenizeError(message, sourceRange(startPosition, snapshot(reader)));
      }
      previousWasSeparator = true;
      advanceCode(reader);
      continue;
    }
    break;
  }

  if ((requireDigit && !sawDigit) || previousWasSeparator) {
    throw new TokenizeError(message, sourceRange(startPosition, snapshot(reader)));
  }
}

function isNumericLiteralSuffixCode(code: number): boolean {
  return code === CODE_I_LOWER || code === CODE_N_LOWER || code === CODE_N_UPPER || code === CODE_L_UPPER;
}

function readNumber(reader: StrReader): string {
  const startPosition = snapshot(reader);
  const startOffset = reader.offset;
  const first = advanceCode(reader);

  if (first === CODE_DOT) {
    readDigitRun(reader, startPosition, isDigitCode, "Invalid number literal", true);
  } else if (first === CODE_ZERO && reader.hasMore) {
    const baseMarker = reader.peekCode();
    if (baseMarker === CODE_X_LOWER || baseMarker === CODE_X_UPPER) {
      advanceCode(reader);
      readDigitRun(reader, startPosition, isHexDigitCode, "Invalid hex number literal", true);
      if (reader.hasMore && isIdentifierPartCode(reader.peekCode()) && !isNumericLiteralSuffixCode(reader.peekCode())) {
        throw new TokenizeError("Invalid hex number literal", sourceRange(startPosition, snapshot(reader)));
      }
    } else if (baseMarker === CODE_B_LOWER || baseMarker === CODE_B_UPPER) {
      advanceCode(reader);
      readDigitRun(reader, startPosition, isBinaryDigitCode, "Invalid binary number literal", true);
      if (reader.hasMore && isIdentifierPartCode(reader.peekCode()) && !isNumericLiteralSuffixCode(reader.peekCode())) {
        throw new TokenizeError("Invalid binary number literal", sourceRange(startPosition, snapshot(reader)));
      }
    } else if (baseMarker === CODE_O_LOWER || baseMarker === CODE_O_UPPER) {
      advanceCode(reader);
      readDigitRun(reader, startPosition, isOctalDigitCode, "Invalid octal number literal", true);
      if (reader.hasMore && isIdentifierPartCode(reader.peekCode()) && !isNumericLiteralSuffixCode(reader.peekCode())) {
        throw new TokenizeError("Invalid octal number literal", sourceRange(startPosition, snapshot(reader)));
      }
    } else {
      readDigitRun(reader, startPosition, isDigitCode, "Invalid number literal", false, true);
    }
  } else {
    readDigitRun(reader, startPosition, isDigitCode, "Invalid number literal", false, true);
  }

  if (reader.hasMore && reader.peekCode() === CODE_DOT) {
    const nextCode = reader.str.charCodeAt(reader.offset + 1);
    if (isDigitCode(nextCode)) {
      advanceCode(reader);
      readDigitRun(reader, startPosition, isDigitCode, "Invalid number literal", true);
    } else if (isTrailingDecimalPointFollower(nextCode)) {
      advanceCode(reader);
    }
  }

  if (reader.hasMore && (reader.peekCode() === CODE_E_LOWER || reader.peekCode() === CODE_E_UPPER)) {
    advanceCode(reader);
    if (reader.hasMore && (reader.peekCode() === CODE_PLUS || reader.peekCode() === CODE_MINUS)) {
      advanceCode(reader);
    }
    readDigitRun(reader, startPosition, isDigitCode, "Invalid exponent in number literal", true);
  }

  if (reader.hasMore) {
    const suffix = reader.peekCode();
    if (
      suffix === CODE_N_LOWER ||
      suffix === CODE_N_UPPER ||
      suffix === CODE_L_UPPER ||
      suffix === CODE_I_LOWER
    ) {
      advanceCode(reader);
    }
  }

  return reader.str.slice(startOffset, reader.offset);
}

function readEscapedString(reader: StrReader, quoteCode: number, start: SourcePosition): string {
  advanceCode(reader);
  let value = "";
  let segmentStart = reader.offset;

  while (reader.hasMore) {
    const code = advanceCode(reader);
    if (code === quoteCode) {
      value += reader.str.slice(segmentStart, reader.offset - 1);
      return value;
    }

    if (code !== CODE_BACKSLASH) {
      continue;
    }

    value += reader.str.slice(segmentStart, reader.offset - 1);

    if (!reader.hasMore) {
      throw new TokenizeError("Unterminated escape sequence in string literal", sourceRange(start, snapshot(reader)));
    }

    const escCode = advanceCode(reader);
    if (escCode === CODE_N_LOWER) {
      value += "\n";
    } else if (escCode === CODE_R_LOWER) {
      value += "\r";
    } else if (escCode === CODE_T_LOWER) {
      value += "\t";
    } else if (escCode === CODE_B_LOWER) {
      value += "\b";
    } else if (escCode === CODE_F_LOWER) {
      value += "\f";
    } else if (escCode === 118) {
      value += "\v";
    } else if (escCode === CODE_ZERO) {
      value += "\0";
    } else if (
      escCode === CODE_BACKSLASH ||
      escCode === CODE_DOUBLE_QUOTE ||
      escCode === CODE_SINGLE_QUOTE ||
      escCode === CODE_SLASH ||
      escCode === CODE_DOLLAR ||
      escCode === CODE_STAR
    ) {
      value += String.fromCharCode(escCode);
    } else if (escCode === CODE_X_LOWER) {
      value += readHexEscape(reader, start, "string literal");
    } else if (escCode === CODE_U_LOWER) {
      value += readUnicodeEscape(reader, start, "string literal");
    } else if (isIdentifierStartCode(escCode) || (escCode >= 33 && escCode <= 126)) {
      value += String.fromCharCode(escCode);
    } else {
      throw new TokenizeError(
        `Unsupported escape sequence \\${String.fromCharCode(escCode)} in string literal`,
        sourceRange(start, snapshot(reader))
      );
    }

    segmentStart = reader.offset;
  }

  throw new TokenizeError("Unterminated string literal", sourceRange(start, snapshot(reader)));
}

function readHexValue(reader: StrReader, length: number, errorMessage: string, start: SourcePosition): number {
  let hexValue = 0;
  for (let i = 0; i < length; i += 1) {
    if (!reader.hasMore) {
      throw new TokenizeError(errorMessage, sourceRange(start, snapshot(reader)));
    }
    const hexCode = advanceCode(reader);
    if (!isHexDigitCode(hexCode)) {
      throw new TokenizeError(errorMessage, sourceRange(start, snapshot(reader)));
    }
    hexValue <<= 4;
    if (hexCode >= CODE_ZERO && hexCode <= CODE_NINE) {
      hexValue += hexCode - CODE_ZERO;
    } else if (hexCode >= CODE_A_UPPER && hexCode <= CODE_F_UPPER) {
      hexValue += hexCode - CODE_A_UPPER + 10;
    } else {
      hexValue += hexCode - CODE_A_LOWER + 10;
    }
  }
  return hexValue;
}

function readHexEscape(reader: StrReader, start: SourcePosition, context: string): string {
  return String.fromCharCode(readHexValue(reader, 2, `Invalid hex escape sequence in ${context}`, start));
}

function readUnicodeEscape(reader: StrReader, start: SourcePosition, context: string): string {
  const message = `Invalid unicode escape sequence in ${context}`;
  if (reader.peekCode() !== CODE_LBRACE) {
    return String.fromCharCode(readHexValue(reader, 4, message, start));
  }
  advanceCode(reader);
  let codePoint = 0;
  do {
    codePoint = codePoint * 16 + readHexValue(reader, 1, message, start);
    if (codePoint > 0x10ffff) {
      throw new TokenizeError(message, sourceRange(start, snapshot(reader)));
    }
  } while (reader.peekCode() !== CODE_RBRACE);
  advanceCode(reader);
  return String.fromCodePoint(codePoint);
}

class TokenFragment {
  constructor(
    public type: TokenType,
    public value: string,
    public range: SourceRange,
    public leadingComments?: TokenComment[],
    public stringQuote?: StringLiteralQuote,
    public template?: TemplateTokenData
  ) {}
}

function readQuotedLiteral(
  reader: StrReader,
  start: SourcePosition,
  characterLiteral: boolean
): { value: string; stringQuote: StringLiteralQuote } {
  if (characterLiteral) {
    advanceCode(reader);
  }
  const quoteCode = reader.peekCode();
  return {
    value: readEscapedString(reader, quoteCode, start),
    stringQuote: quoteCode === CODE_SINGLE_QUOTE ? "single" : "double"
  };
}

function quotedLiteralTokenType(
  reader: StrReader,
  characterLiteralsEnabled: boolean
): TokenType.STRING | TokenType.CHARACTER | undefined {
  const code = reader.peekCode();
  if (code === CODE_DOUBLE_QUOTE || code === CODE_SINGLE_QUOTE) {
    return TokenType.STRING;
  }
  if (characterLiteralsEnabled && code === CODE_HASH &&
    (peekNextCode(reader) === CODE_DOUBLE_QUOTE || peekNextCode(reader) === CODE_SINGLE_QUOTE)) {
    return TokenType.CHARACTER;
  }
  return undefined;
}

function syntheticRangeAt(position: SourcePosition): SourceRange {
  return sourceRange(position, position);
}

function readTemplateAsConcatenation(
  reader: StrReader,
  start: SourcePosition,
  vexaExtensionsEnabled: boolean,
  previous?: ScannedToken
): TokenFragment[] {
  const allowShorthand = vexaExtensionsEnabled && (tokenAllowsRegExpLiteral(previous) || previous?.value === "yield");
  const fragments: TokenFragment[] = [];
  const parts: string[] = [];
  const argumentOffsets: number[] = [];
  const pushFragment = (fragment: TokenFragment): void => {
    fragments.push(fragment);
  };
  const pushSymbol = (value: string, position: SourcePosition): void => {
    pushFragment(new TokenFragment(TokenType.SYMBOL, value, syntheticRangeAt(position)));
  };

  const pushLiteralString = (
    value: string,
    literalStart: SourcePosition,
    literalEnd: SourcePosition
  ): void => {
    pushFragment(new TokenFragment(TokenType.STRING, value, sourceRange(literalStart, literalEnd)));
  };

  const pushPlusIfNeeded = (position: SourcePosition): void => {
    if (fragments.length > 0) {
      pushSymbol("+", position);
    }
  };

  advanceCode(reader);
  let literalStart = snapshot(reader);
  // Only braced interpolations split raw segments passed to a tag. The parser
  // can discover the tag after a type argument list, once scanning is done.
  let rawStart = reader.offset;
  let literalValue = "";
  let segmentStart = reader.offset;
  let hadInterpolation = false;

  while (reader.hasMore) {
    const charStart = snapshot(reader);
    const code = advanceCode(reader);

    if (code === CODE_BACKTICK) {
      literalValue += reader.str.slice(segmentStart, reader.offset - 1);
      if (hadInterpolation || literalValue.length > 0) {
        pushPlusIfNeeded(charStart);
        pushLiteralString(literalValue, literalStart, charStart);
      } else {
        pushLiteralString("", start, snapshot(reader));
      }
      parts.push(reader.str.slice(rawStart, charStart.offset));
      fragments[0]!.template = { parts, argumentOffsets, endOffset: reader.offset };
      return fragments;
    }

    if (code === CODE_BACKSLASH) {
      literalValue += reader.str.slice(segmentStart, reader.offset - 1);
      if (!reader.hasMore) {
        throw new TokenizeError("Unterminated escape sequence in template literal", sourceRange(start, snapshot(reader)));
      }
      const escStart = snapshot(reader);
      const escCode = advanceCode(reader);
      if (escCode === CODE_N_LOWER) {
        literalValue += "\n";
      } else if (escCode === CODE_R_LOWER) {
        literalValue += "\r";
      } else if (escCode === CODE_T_LOWER) {
        literalValue += "\t";
      } else if (escCode === CODE_B_LOWER) {
        literalValue += "\b";
      } else if (escCode === CODE_F_LOWER) {
        literalValue += "\f";
      } else if (escCode === 118) {
        literalValue += "\v";
      } else if (escCode === CODE_ZERO) {
        literalValue += "\0";
      } else if (
        escCode === CODE_BACKSLASH ||
        escCode === CODE_DOUBLE_QUOTE ||
        escCode === CODE_SINGLE_QUOTE ||
        escCode === CODE_BACKTICK ||
        escCode === CODE_SLASH ||
        escCode === CODE_DOLLAR ||
        escCode === CODE_STAR
      ) {
        literalValue += String.fromCharCode(escCode);
      } else if (escCode === CODE_X_LOWER) {
        literalValue += readHexEscape(reader, start, "template literal");
      } else if (escCode === CODE_U_LOWER) {
        literalValue += readUnicodeEscape(reader, start, "template literal");
      } else if (isIdentifierStartCode(escCode) || (escCode >= 33 && escCode <= 126)) {
        literalValue += String.fromCharCode(escCode);
      } else {
        throw new TokenizeError(
          `Unsupported escape sequence \\${String.fromCharCode(escCode)} in template literal`,
          sourceRange(escStart, snapshot(reader))
        );
      }
      segmentStart = reader.offset;
      continue;
    }

    const isBracedInterpolation = code === CODE_DOLLAR && reader.hasMore && reader.peekCode() === CODE_LBRACE;
    const isShorthandInterpolation =
      allowShorthand &&
      code === CODE_DOLLAR &&
      reader.hasMore &&
      isIdentifierStartCode(identifierCode(reader));
    if (isBracedInterpolation || isShorthandInterpolation) {
      literalValue += reader.str.slice(segmentStart, reader.offset - 1);
      hadInterpolation = true;
      const interpolationStart = charStart;
      if (literalValue.length > 0 || fragments.length === 0) {
        pushPlusIfNeeded(interpolationStart);
        pushLiteralString(literalValue, literalStart, interpolationStart);
      }
      literalValue = "";

      if (isShorthandInterpolation) {
        const identifierStart = snapshot(reader);
        const identifier = readIdentifier(reader);
        pushPlusIfNeeded(interpolationStart);
        pushSymbol("(", interpolationStart);
        pushFragment(new TokenFragment(
          TokenType.IDENTIFIER,
          identifier,
          sourceRange(identifierStart, snapshot(reader))
        ));
        pushSymbol(")", snapshot(reader));
        literalStart = snapshot(reader);
        segmentStart = reader.offset;
        continue;
      }

      parts.push(reader.str.slice(rawStart, interpolationStart.offset));
      const interpolationOpen = snapshot(reader);
      argumentOffsets.push(interpolationOpen.offset);
      advanceCode(reader);

      pushPlusIfNeeded(interpolationOpen);
      pushSymbol("(", interpolationOpen);

      let interpolationPendingComments: TokenComment[] = [];
      let interpolationPreviousToken: Token | undefined = new Token(TokenType.SYMBOL, "(", -1, syntheticRangeAt(interpolationOpen));
      let depth = 1;
      while (reader.hasMore) {
        const interpolationCode = reader.peekCode();

        if (isWhitespaceCode(interpolationCode)) {
          advanceCode(reader);
          continue;
        }

        const comment = readComment(reader);
        if (comment) {
          interpolationPendingComments.push(comment);
          continue;
        }

        const tokenStart = snapshot(reader);
        if (interpolationCode === 123) {
          depth += 1;
          advanceCode(reader);
          pushFragment(new TokenFragment(
            TokenType.SYMBOL,
            "{",
            sourceRange(tokenStart, snapshot(reader)),
            interpolationPendingComments.length > 0 ? interpolationPendingComments : undefined
          ));
          interpolationPendingComments = [];
          continue;
        }

        if (interpolationCode === 125) {
          depth -= 1;
          if (depth === 0) {
            advanceCode(reader);
            break;
          }
          advanceCode(reader);
          pushFragment(new TokenFragment(
            TokenType.SYMBOL,
            "}",
            sourceRange(tokenStart, snapshot(reader)),
            interpolationPendingComments.length > 0 ? interpolationPendingComments : undefined
          ));
          interpolationPendingComments = [];
          continue;
        }

        let type: Token["type"];
        let value: string;
        let stringQuote: StringLiteralQuote | undefined;
        const quotedLiteralType = quotedLiteralTokenType(reader, vexaExtensionsEnabled);
        if (
          interpolationCode === CODE_SLASH &&
          reader.offset + 1 < reader.str.length &&
          peekNextCode(reader) !== CODE_SLASH &&
          peekNextCode(reader) !== CODE_STAR &&
          peekNextCode(reader) !== CODE_EQUALS &&
          tokenAllowsRegExpLiteral(interpolationPreviousToken)
        ) {
          type = TokenType.REGEXP;
          value = readRegExpLiteral(reader, tokenStart);
        } else if (quotedLiteralType !== undefined) {
          type = quotedLiteralType;
          const quotedLiteral = readQuotedLiteral(
            reader,
            tokenStart,
            quotedLiteralType === TokenType.CHARACTER
          );
          value = quotedLiteral.value;
          stringQuote = quotedLiteral.stringQuote;
        } else if (interpolationCode === CODE_BACKTICK) {
          const nestedFragments = readTemplateAsConcatenation(
            reader,
            tokenStart,
            vexaExtensionsEnabled,
            interpolationPreviousToken
          );
          for (const fragment of nestedFragments) {
            pushFragment(new TokenFragment(
              fragment.type,
              fragment.value,
              fragment.range,
              interpolationPendingComments.length > 0
                ? interpolationPendingComments
                : fragment.leadingComments,
              fragment.stringQuote,
              fragment.template
            ));
            interpolationPendingComments = [];
            interpolationPreviousToken = new Token(
              fragment.type,
              fragment.value,
              -1,
              fragment.range,
              fragment.leadingComments,
              fragment.stringQuote
            );
          }
          continue;
        } else if (isIdentifierStartCode(identifierCode(reader))) {
          type = TokenType.IDENTIFIER;
          value = readIdentifier(reader);
        } else if (
          isDigitCode(interpolationCode) ||
          (interpolationCode === CODE_DOT && isDigitCode(peekNextCode(reader)))
        ) {
          type = TokenType.NUMBER;
          value = readNumber(reader);
        } else {
          value = readSymbol(reader);
          type = symbolType(value, interpolationPreviousToken, vexaExtensionsEnabled);
        }

        const range = sourceRange(tokenStart, snapshot(reader));
        pushFragment(new TokenFragment(
          type,
          value,
          range,
          interpolationPendingComments.length > 0 ? interpolationPendingComments : undefined,
          stringQuote
        ));
        interpolationPreviousToken = new Token(
          type,
          value,
          -1,
          range,
          undefined,
          stringQuote
        );
        interpolationPendingComments = [];
      }

      if (depth !== 0) {
        throw new TokenizeError("Unterminated template interpolation", sourceRange(start, snapshot(reader)));
      }

      pushSymbol(")", snapshot(reader));
      rawStart = reader.offset;
      literalStart = snapshot(reader);
      segmentStart = reader.offset;
      continue;
    }
  }

  throw new TokenizeError("Unterminated template literal", sourceRange(start, snapshot(reader)));
}

// A topic ends an operand, so the slash following it starts division.
function symbolType(value: string, previous: ScannedToken | undefined, vexa: boolean): TokenType {
  return value === "%" && vexa && tokenAllowsRegExpLiteral(previous) ? TokenType.TOPIC : TokenType.SYMBOL;
}

function readSymbol(reader: StrReader): string {
  const ch = advanceCode(reader);
  const next = reader.peekCode();

  if (ch === CODE_PIPE && next === CODE_GT) {
    advanceCode(reader);
    return "|>";
  }
  if (ch === CODE_PIPE && next === CODE_PIPE) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "||=";
    }
    return "||";
  }
  if (ch === CODE_PIPE && next === CODE_EQUALS) {
    advanceCode(reader);
    return "|=";
  }

  if (ch === CODE_AMPERSAND && next === CODE_AMPERSAND) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "&&=";
    }
    return "&&";
  }
  if (ch === CODE_AMPERSAND && next === CODE_EQUALS) {
    advanceCode(reader);
    return "&=";
  }

  if (ch === CODE_CARET && next === CODE_EQUALS) {
    advanceCode(reader);
    return "^=";
  }

  if (ch === CODE_PLUS && next === CODE_EQUALS) {
    advanceCode(reader);
    return "+=";
  }
  if (ch === CODE_PLUS && next === CODE_PLUS) {
    advanceCode(reader);
    return "++";
  }
  if (ch === CODE_COLON && next === CODE_COLON) {
    advanceCode(reader);
    return "::";
  }
  if (ch === CODE_QUESTION && next === CODE_QUESTION) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "??=";
    }
    return "??";
  }
  if (ch === CODE_QUESTION && next === CODE_DOT) {
    advanceCode(reader);
    return "?.";
  }
  if (ch === CODE_BANG && next === CODE_DOT) {
    advanceCode(reader);
    return "!.";
  }
  if (ch === CODE_DOT && next === CODE_DOT) {
    const afterTwo = reader.str.charCodeAt(reader.offset + 1);
    if (afterTwo === CODE_DOT) {
      advanceCode(reader);
      advanceCode(reader);
      return "...";
    }
    if (afterTwo === CODE_LT) {
      advanceCode(reader);
      advanceCode(reader);
      return "..<";
    }
    advanceCode(reader);
    return "..";
  }
  if (ch === CODE_EQUALS && next === CODE_EQUALS) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "===";
    }
    return "==";
  }
  if (ch === CODE_EQUALS && next === CODE_GT) {
    advanceCode(reader);
    return "=>";
  }
  if (ch === CODE_BANG && next === CODE_EQUALS) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "!==";
    }
    return "!=";
  }
  if (ch === CODE_MINUS && next === CODE_EQUALS) {
    advanceCode(reader);
    return "-=";
  }
  if (ch === CODE_MINUS && next === CODE_GT) {
    advanceCode(reader);
    return "->";
  }
  if (ch === CODE_MINUS && next === CODE_MINUS) {
    advanceCode(reader);
    return "--";
  }
  if (ch === CODE_STAR && next === CODE_STAR) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "**=";
    }
    return "**";
  }
  if (ch === CODE_STAR && next === CODE_EQUALS) {
    advanceCode(reader);
    return "*=";
  }
  if (ch === CODE_SLASH && next === CODE_EQUALS) {
    advanceCode(reader);
    return "/=";
  }
  if (ch === CODE_PERCENT && next === CODE_EQUALS) {
    advanceCode(reader);
    return "%=";
  }
  if (ch === CODE_LT && next === CODE_LT) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return "<<=";
    }
    return "<<";
  }
  if (ch === CODE_LT && next === CODE_EQUALS) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_GT) {
      advanceCode(reader);
      return "<=>";
    }
    return "<=";
  }
  if (ch === CODE_GT && next === CODE_GT) {
    advanceCode(reader);
    if (reader.peekCode() === CODE_GT) {
      advanceCode(reader);
      if (reader.peekCode() === CODE_EQUALS) {
        advanceCode(reader);
        return ">>>=";
      }
      return ">>>";
    }
    if (reader.peekCode() === CODE_EQUALS) {
      advanceCode(reader);
      return ">>=";
    }
    return ">>";
  }
  if (ch === CODE_GT && next === CODE_EQUALS) {
    advanceCode(reader);
    return ">=";
  }

  return String.fromCharCode(ch);
}

export interface TokenizeOptions {
  /**
   * When enabled, embedded XML/JSX is recognized: a `<` in expression position
   * followed by a tag name (or `>` for a fragment) starts a JSX element instead
   * of a less-than operator. VexaScript always tokenizes with this on; TypeScript
   * mode enables it through the `jsx` parser option.
   */
  jsx?: boolean;
  /**
   * VexaScript accepts `$name` as shorthand for `${name}` in template literals.
   * TypeScript mode keeps the standard braced interpolation syntax only.
   */
  language?: TokenizeLanguage;
}

export type TokenizeLanguage = "vexa" | "typescript";

// Both generic arrows and interface call signatures start with a type
// parameter list followed by a parameter list, which can resemble JSX.
function startsGenericSignature(reader: StrReader, previous: ScannedToken | undefined): boolean {
  const text = reader.str;
  let index = reader.offset;
  const skipTrivia = (): void => {
    while (index < text.length) {
      if (isWhitespaceCode(text.charCodeAt(index))) {
        index++;
      } else if (text.startsWith("//", index)) {
        while (index < text.length && text[index] !== "\n") index++;
      } else if (text.startsWith("/*", index)) {
        const end = text.indexOf("*/", index + 2);
        index = end < 0 ? text.length : end + 2;
      } else {
        break;
      }
    }
  };
  const skipGroup = (open: string, close: string): boolean => {
    if (text[index] !== open) return false;
    let depth = 1;
    index++;
    while (index < text.length) {
      skipTrivia();
      const ch = text[index++];
      if (ch === "'" || ch === '"' || ch === "`") {
        while (index < text.length) {
          const value = text[index++];
          if (value === ch) break;
          if (value === "\\") index++;
        }
      } else if (ch === open) {
        depth++;
      } else if (ch === close && !(close === ">" && text[index - 2] === "=") && --depth === 0) {
        skipTrivia();
        return true;
      }
    }
    return false;
  };
  if (!skipGroup("<", ">") || !skipGroup("(", ")")) return false;
  const hasReturnType = text[index] === ":";
  const member = previous?.value === "{" || previous?.value === ";" || previous?.value === ",";
  do {
    if (member && hasReturnType && (text[index] === ";" || text[index] === "}")) return true;
    if (text.startsWith("=>", index) || text.startsWith("->", index)) return true;
    if (text.startsWith("</", index)) return false;
  } while (hasReturnType && ++index < text.length);
  return false;
}

function readNonTemplateCodeFragment(
  reader: StrReader,
  previousSignificantToken: ScannedToken | undefined,
  regularExpressionMatchArm: boolean = false,
  characterLiteralsEnabled: boolean = true
): TokenFragment {
  const code = reader.peekCode();
  const start = snapshot(reader);
  let type: Token["type"];
  let value: string;
  let stringQuote: StringLiteralQuote | undefined;
  const quotedLiteralType = quotedLiteralTokenType(reader, characterLiteralsEnabled);
  if (
    code === CODE_SLASH &&
    peekNextCode(reader) !== CODE_SLASH &&
    peekNextCode(reader) !== CODE_STAR &&
    (tokenAllowsRegExpLiteral(previousSignificantToken) || regularExpressionMatchArm)
  ) {
    type = TokenType.REGEXP;
    value = readRegExpLiteral(reader, start);
  } else if (quotedLiteralType !== undefined) {
    type = quotedLiteralType;
    const quotedLiteral = readQuotedLiteral(
      reader,
      start,
      quotedLiteralType === TokenType.CHARACTER
    );
    value = quotedLiteral.value;
    stringQuote = quotedLiteral.stringQuote;
  } else if (isIdentifierStartCode(identifierCode(reader))) {
    type = TokenType.IDENTIFIER;
    value = readIdentifier(reader);
  } else if (isDigitCode(code) || (code === CODE_DOT && isDigitCode(peekNextCode(reader)))) {
    type = TokenType.NUMBER;
    value = readNumber(reader);
  } else {
    value = readSymbol(reader);
    type = symbolType(value, previousSignificantToken, characterLiteralsEnabled);
  }
  return new TokenFragment(
    type,
    value,
    sourceRange(start, snapshot(reader)),
    undefined,
    stringQuote
  );
}

export function tokenize(input: string, options: TokenizeOptions = {}): Token[] {
  return scanTokens(input, options);
}

export function visitTokens(input: string, options: TokenizeOptions, visit: (token: ScannedToken) => void): void {
  scanTokens(input, options, visit);
}

function scanTokens(input: string, options: TokenizeOptions, visit?: (token: ScannedToken) => void): Token[] {
  const jsxEnabled = options.jsx ?? false;
  const vexaExtensionsEnabled = options.language !== "typescript";
  const reader = new StrReader(input);
  const tokens: Token[] = [];
  let pendingComments: TokenComment[] = [];
  let previousSignificantToken: ScannedToken | undefined;
  let readJsxElement: () => void;
  const jsxOpenTagNames: Array<string | null> = [];

  const pushFragment = (fragment: TokenFragment): void => {
    if (visit) {
      visit(fragment);
      previousSignificantToken = fragment;
      if (pendingComments.length > 0) pendingComments = [];
      return;
    }
    const leadingComments: TokenComment[] | undefined =
      pendingComments.length > 0 ? pendingComments.slice() : fragment.leadingComments;
    const token = new Token(
      fragment.type,
      fragment.value,
      tokens.length,
      fragment.range,
      leadingComments && leadingComments.length > 0 ? leadingComments : undefined,
      fragment.stringQuote
    );
    if (fragment.template) {
      Object.defineProperty(token, "template", { value: fragment.template });
    }
    tokens.push(token);
    previousSignificantToken = token;
    pendingComments = [];
  };

  const pushSymbol = (value: string, start: SourcePosition): void => {
    pushFragment(new TokenFragment(TokenType.SYMBOL, value, sourceRange(start, snapshot(reader))));
  };

  const skipInlineWhitespace = (): void => {
    while (reader.hasMore && isWhitespaceCode(reader.peekCode())) {
      advanceCode(reader);
    }
  };

  // Reads a single JSX name segment, allowing hyphens for custom elements and
  // namespaced/data attributes (e.g. `data-id`).
  const readJsxNameToken = (): string => {
    const start = snapshot(reader);
    let value = "";
    while (reader.hasMore) {
      const code = reader.peekCode();
      if (isIdentifierPartCode(code) || code === CODE_MINUS) {
        value += String.fromCharCode(advanceCode(reader));
        continue;
      }
      break;
    }
    pushFragment(new TokenFragment(TokenType.IDENTIFIER, value, sourceRange(start, snapshot(reader))));
    return value;
  };

  // Reads a (possibly dotted) JSX tag name such as `div` or `Foo.Bar`.
  const readJsxTagName = (): string => {
    let value = readJsxNameToken();
    while (reader.hasMore && reader.peekCode() === CODE_DOT) {
      const dotStart = snapshot(reader);
      advanceCode(reader);
      pushSymbol(".", dotStart);
      value += "." + readJsxNameToken();
    }
    return value;
  };

  const peekJsxClosingTagName = (): string | null | undefined => {
    const source = reader.str;
    let index = reader.offset;
    if (source.charCodeAt(index) !== CODE_LT || source.charCodeAt(index + 1) !== CODE_SLASH) {
      return undefined;
    }
    index += 2;
    while (isWhitespaceCode(source.charCodeAt(index))) index += 1;
    if (source.charCodeAt(index) === CODE_GT) return null;
    if (!isIdentifierStartCode(source.charCodeAt(index))) return undefined;

    const segments: string[] = [];
    while (true) {
      const start = index;
      while (isIdentifierPartCode(source.charCodeAt(index)) || source.charCodeAt(index) === CODE_MINUS) index += 1;
      segments.push(source.slice(start, index));
      if (source.charCodeAt(index) !== CODE_DOT) break;
      index += 1;
      if (!isIdentifierStartCode(source.charCodeAt(index))) return undefined;
    }
    while (isWhitespaceCode(source.charCodeAt(index))) index += 1;
    return source.charCodeAt(index) === CODE_GT ? segments.join(".") : undefined;
  };

  // Reads `{ ... }` as the open brace, the inner code tokens (which may contain
  // nested JSX), and the matching close brace.
  const readJsxExpressionContainer = (): void => {
    const braceStart = snapshot(reader);
    advanceCode(reader);
    pushSymbol("{", braceStart);
    let depth = 1;
    let atContainerStart = true;
    while (reader.hasMore) {
      const code = reader.peekCode();
      if (isWhitespaceCode(code)) {
        advanceCode(reader);
        continue;
      }
      const comment = readComment(reader);
      if (comment) {
        pendingComments.push(comment);
        continue;
      }
      if (code === CODE_LBRACE) {
        const start = snapshot(reader);
        advanceCode(reader);
        pushSymbol("{", start);
        depth += 1;
        atContainerStart = false;
        continue;
      }
      if (code === CODE_RBRACE) {
        const start = snapshot(reader);
        advanceCode(reader);
        depth -= 1;
        pushSymbol("}", start);
        if (depth === 0) {
          return;
        }
        continue;
      }
      if (atContainerStart && code === CODE_SLASH && isIdentifierStartCode(peekNextCode(reader))) {
        // JSX block closing markers such as `{/if}` and `{/for}` start with a
        // slash that would otherwise be tokenized as a regular-expression
        // literal. Keep it as punctuation for the JSX parser.
        const start = snapshot(reader);
        advanceCode(reader);
        pushSymbol("/", start);
        atContainerStart = false;
        continue;
      }
      if (
        jsxEnabled &&
        code === CODE_LT &&
        tokenAllowsRegExpLiteral(previousSignificantToken)
      ) {
        const nextCode = peekNextCode(reader);
        if (nextCode === CODE_GT || (isIdentifierStartCode(nextCode) && !startsGenericSignature(reader, previousSignificantToken))) {
          readJsxElement();
          atContainerStart = false;
          continue;
        }
      }
      if (code === CODE_BACKTICK) {
        for (const fragment of readTemplateAsConcatenation(
          reader,
          snapshot(reader),
          vexaExtensionsEnabled,
          previousSignificantToken
        )) {
          pushFragment(fragment);
        }
        atContainerStart = false;
        continue;
      }
      pushFragment(readNonTemplateCodeFragment(
        reader,
        previousSignificantToken,
        code === CODE_SLASH && looksLikeRegularExpressionMatchArm(reader.str, reader.offset),
        vexaExtensionsEnabled
      ));
      atContainerStart = false;
    }
    throw new TokenizeError("Unterminated JSX expression container", sourceRange(braceStart, snapshot(reader)));
  };

  const readJsxAttributes = (): void => {
    while (true) {
      skipInlineWhitespace();
      if (!reader.hasMore) {
        const position = snapshot(reader);
        throw new TokenizeError("Unterminated JSX opening tag", sourceRange(position, position));
      }
      const code = reader.peekCode();
      if (code === CODE_GT || code === CODE_SLASH) {
        return;
      }
      if (code === CODE_LBRACE) {
        // Spread attribute `{...expr}`.
        readJsxExpressionContainer();
        continue;
      }
      if (!isIdentifierStartCode(code)) {
        const position = snapshot(reader);
        throw new TokenizeError("Unexpected character in JSX opening tag", sourceRange(position, position));
      }
      readJsxNameToken();
      skipInlineWhitespace();
      if (reader.peekCode() === CODE_EQUALS) {
        const eqStart = snapshot(reader);
        advanceCode(reader);
        pushSymbol("=", eqStart);
        skipInlineWhitespace();
        const valueCode = reader.peekCode();
        if (valueCode === CODE_DOUBLE_QUOTE || valueCode === CODE_SINGLE_QUOTE) {
          const stringStart = snapshot(reader);
          const value = readEscapedString(reader, valueCode, stringStart);
          pushFragment(new TokenFragment(
            TokenType.STRING,
            value,
            sourceRange(stringStart, snapshot(reader)),
            undefined,
            valueCode === CODE_SINGLE_QUOTE ? "single" : "double"
          ));
        } else if (valueCode === CODE_LBRACE) {
          readJsxExpressionContainer();
        } else {
          const position = snapshot(reader);
          throw new TokenizeError("Expected JSX attribute value", sourceRange(position, position));
        }
      }
    }
  };

  const readJsxClosingTag = (): void => {
    const ltStart = snapshot(reader);
    advanceCode(reader);
    pushSymbol("<", ltStart);
    const slashStart = snapshot(reader);
    advanceCode(reader);
    pushSymbol("/", slashStart);
    skipInlineWhitespace();
    if (reader.peekCode() !== CODE_GT) {
      readJsxTagName();
      skipInlineWhitespace();
    }
    const gtStart = snapshot(reader);
    if (reader.peekCode() !== CODE_GT) {
      throw new TokenizeError("Expected '>' to close JSX closing tag", sourceRange(gtStart, snapshot(reader)));
    }
    advanceCode(reader);
    pushSymbol(">", gtStart);
  };

  const readJsxChildren = (): void => {
    while (true) {
      const textStart = snapshot(reader);
      let text = "";
      while (reader.hasMore) {
        const code = reader.peekCode();
        if (code === CODE_LT || code === CODE_LBRACE) {
          break;
        }
        text += String.fromCharCode(advanceCode(reader));
      }
      if (text.length > 0) {
        pushFragment(new TokenFragment(TokenType.JSX_TEXT, text, sourceRange(textStart, snapshot(reader))));
      }
      if (!reader.hasMore) {
        throw new TokenizeError("Unterminated JSX element", sourceRange(textStart, snapshot(reader)));
      }
      const code = reader.peekCode();
      if (code === CODE_LBRACE) {
        readJsxExpressionContainer();
        continue;
      }
      // code === CODE_LT
      if (peekNextCode(reader) === CODE_SLASH) {
        const closingTagName = peekJsxClosingTagName();
        const currentIndex = jsxOpenTagNames.length - 1;
        const currentTagName = jsxOpenTagNames[currentIndex];
        if (
          closingTagName !== undefined
          && closingTagName !== currentTagName
          && jsxOpenTagNames.slice(0, currentIndex).includes(closingTagName)
        ) {
          return;
        }
        readJsxClosingTag();
        return;
      }
      readJsxElement();
    }
  };

  readJsxElement = (): void => {
    const ltStart = snapshot(reader);
    advanceCode(reader);
    pushSymbol("<", ltStart);

    if (reader.peekCode() === CODE_GT) {
      // Fragment `<>...</>`.
      const gtStart = snapshot(reader);
      advanceCode(reader);
      pushSymbol(">", gtStart);
      jsxOpenTagNames.push(null);
      try {
        readJsxChildren();
      } finally {
        jsxOpenTagNames.pop();
      }
      return;
    }

    const tagName = readJsxTagName();
    readJsxAttributes();

    if (reader.peekCode() === CODE_SLASH) {
      const slashStart = snapshot(reader);
      advanceCode(reader);
      pushSymbol("/", slashStart);
      const gtStart = snapshot(reader);
      if (reader.peekCode() !== CODE_GT) {
        throw new TokenizeError("Expected '>' to close self-closing JSX element", sourceRange(gtStart, snapshot(reader)));
      }
      advanceCode(reader);
      pushSymbol(">", gtStart);
      return;
    }

    const gtStart = snapshot(reader);
    if (reader.peekCode() !== CODE_GT) {
      throw new TokenizeError("Expected '>' in JSX opening tag", sourceRange(gtStart, snapshot(reader)));
    }
    advanceCode(reader);
    pushSymbol(">", gtStart);
    jsxOpenTagNames.push(tagName);
    try {
      readJsxChildren();
    } finally {
      jsxOpenTagNames.pop();
    }
  };

  while (reader.hasMore) {
    const code = reader.peekCode();
    const shebang = readShebangLine(reader);
    if (shebang) {
      pendingComments.push(shebang);
      continue;
    }

    if (isWhitespaceCode(code)) {
      advanceCode(reader);
      continue;
    }

    const comment = readComment(reader);
    if (comment) {
      pendingComments.push(comment);
      continue;
    }

    if (
      jsxEnabled &&
      code === CODE_LT &&
      tokenAllowsRegExpLiteral(previousSignificantToken)
    ) {
      const nextCode = peekNextCode(reader);
      if (nextCode === CODE_GT || (isIdentifierStartCode(nextCode) && !startsGenericSignature(reader, previousSignificantToken))) {
        readJsxElement();
        continue;
      }
    }
    if (code === CODE_BACKTICK) {
      for (const fragment of readTemplateAsConcatenation(
        reader,
        snapshot(reader),
        vexaExtensionsEnabled,
        previousSignificantToken
      )) {
        pushFragment(fragment);
      }
      continue;
    }
    pushFragment(readNonTemplateCodeFragment(
      reader,
      previousSignificantToken,
      code === CODE_SLASH && looksLikeRegularExpressionMatchArm(reader.str, reader.offset),
      vexaExtensionsEnabled
    ));
  }

  const eofPosition = snapshot(reader);
  const eofRange = sourceRange(eofPosition, eofPosition);
  if (visit) visit(new TokenFragment(TokenType.END_OF_FILE, "<eof>", eofRange));
  else tokens.push(new Token(
    TokenType.END_OF_FILE,
    "<eof>",
    tokens.length,
    eofRange,
    pendingComments.length > 0 ? pendingComments : undefined
  ));

  return tokens;
}

export function tokenizeReader(input: string, options: TokenizeOptions = {}): ListReader<Token> {
    return new ListReader(tokenize(input, options))
}
