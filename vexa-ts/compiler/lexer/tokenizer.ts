import { StrReader } from "compiler/utils/StrReader";
import { ListReader } from "compiler/utils/ListReader";
import { JsxScanner, startsGenericSignature } from "./jsx";
import { allowsRegExp, codeToken } from "./literals";
import { template } from "./template";
import { fragment, snapshot, TokenBuffer, TokenType, type Token } from "./tokenBuffer";
import { Code, identifierCodeAt, identifierStart, skipTrivia } from "./tokenHelpers";

export {
  SourcePosition, SourceRange, Token, TokenComment, TokenCommentKind, TokenizeError, TokenType, tokenTypeName,
  type StringLiteralQuote
} from "./tokenBuffer";
export { looksLikeRegularExpressionMatchArm } from "./literals";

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

export function tokenize(input: string, options: TokenizeOptions = {}): Token[] {
  return tokenizeBuffer(input, options);
}

export function visitTokens(input: string, options: TokenizeOptions, visit: (token: Token) => void): void {
  tokenizeBuffer(input, options, visit);
}

function tokenizeBuffer(input: string, options: TokenizeOptions, visit?: (token: Token) => void): Token[] {
  const vexa = options.language !== "typescript";
  const reader = new StrReader(input);
  const buffer = new TokenBuffer(visit);
  const jsx = options.jsx ? new JsxScanner(reader, buffer, readCodeToken) : undefined;

  function readCodeToken(c: number): void {
    const previous = buffer.previous;
    if (jsx && c === Code.Less && allowsRegExp(previous)) {
      const next = identifierCodeAt(input, reader.offset + 1);
      if (next === Code.Greater || (identifierStart(next) && !startsGenericSignature(reader, previous))) {
        jsx.jsxElement();
        return;
      }
    }
    if (c === Code.Backtick) {
      for (const token of template(reader, previous, vexa)) buffer.push(token);
    } else {
      buffer.push(codeToken(reader, previous, vexa, c));
    }
  }

  while (reader.hasMore) {
    const c = reader.peekCode();
    if (!skipTrivia(reader, buffer.pending, c)) readCodeToken(c);
  }
  buffer.push(fragment(reader, snapshot(reader), TokenType.END_OF_FILE, "<eof>"));
  return buffer.tokens;
}

export function tokenizeReader(input: string, options: TokenizeOptions = {}): ListReader<Token> {
  return new ListReader(tokenize(input, options));
}
