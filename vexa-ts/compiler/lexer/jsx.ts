import type { StrReader } from "compiler/utils/StrReader";
import { quoted } from "./literals";
import { fail, fragment, snapshot, TokenType, type Token, type TokenBuffer } from "./tokenBuffer";
import { identifierCode, identifierCodeAt, identifierStart, nameEnd, readName, skipTrivia, whitespace } from "./tokenHelpers";

// Both generic arrows and interface call signatures start with a type
// parameter list followed by a parameter list, which can resemble JSX.
export function startsGenericSignature(reader: StrReader, previous: Token | undefined): boolean {
  const text = reader.str;
  let index = reader.offset;
  const skipTrivia = (): void => {
    while (index < text.length) {
      if (whitespace(text.charCodeAt(index))) {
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

function skipWhitespace(text: string, index: number): number {
  while (whitespace(text.charCodeAt(index))) index++;
  return index;
}

export class JsxScanner {
  private readonly openTags: string[] = [];

  constructor(private readonly reader: StrReader, private readonly buffer: TokenBuffer, private readonly readCodeToken: (code: number) => void) {}

  private punctuation(): void {
    const start = snapshot(this.reader);
    this.buffer.push(fragment(this.reader, start, TokenType.SYMBOL, this.reader.read()));
  }

  private jsxName(): string {
    const start = snapshot(this.reader);
    if (!identifierStart(identifierCode(this.reader))) fail(this.reader, start, "Expected JSX tag name");
    const value = readName(this.reader, true);
    this.buffer.push(fragment(this.reader, start, TokenType.IDENTIFIER, value));
    return value;
  }

  private jsxTag(): string {
    let tag = this.jsxName();
    while (this.reader.peek() === ".") {
      this.punctuation();
      tag += "." + this.jsxName();
    }
    return tag;
  }

  private jsxExpectEnd(message: string): void {
    if (this.reader.peek() !== ">") fail(this.reader, snapshot(this.reader), message);
    this.punctuation();
  }

  jsxElement(): void {
    this.punctuation();
    let tag = "";
    if (this.reader.peek() !== ">") {
      tag = this.jsxTag();
      this.jsxAttributes();
    }
    if (this.reader.peek() === "/") {
      this.punctuation();
      this.jsxExpectEnd("Expected '>' to close self-closing JSX element");
      return;
    }
    this.jsxExpectEnd("Expected '>' in JSX opening tag");
    this.openTags.push(tag);
    this.jsxChildren();
    this.openTags.pop();
  }

  private skipWhitespace(): void {
    const reader = this.reader;
    reader.skip(skipWhitespace(reader.str, reader.offset) - reader.offset);
  }

  private jsxAttributes(): void {
    const reader = this.reader;
    while (true) {
      this.skipWhitespace();
      switch (reader.peek()) {
        case "": return fail(reader, snapshot(reader), "Unterminated JSX opening tag");
        case ">": case "/": return;
        case "{":
          this.jsxExpression();
          continue;
      }
      if (!identifierStart(identifierCode(reader))) fail(reader, snapshot(reader), "Unexpected character in JSX opening tag");
      this.jsxName();
      this.skipWhitespace();
      if (reader.peek() !== "=") continue;
      this.punctuation();
      this.skipWhitespace();
      switch (reader.peek()) {
        case '"': case "'":
          this.buffer.push(quoted(reader, snapshot(reader), TokenType.STRING));
          break;
        case "{":
          this.jsxExpression();
          break;
        default: fail(reader, snapshot(reader), "Expected JSX attribute value");
      }
    }
  }

  // A leading slash can also start a regular expression such as /if/.
  private jsxBlockEnd(): boolean {
    const text = this.reader.str;
    const start = this.reader.offset + 1;
    return identifierStart(identifierCodeAt(text, start)) && text[skipWhitespace(text, nameEnd(text, start, false))] === "}";
  }

  private jsxExpression(): void {
    const reader = this.reader;
    const start = snapshot(reader);
    this.punctuation();
    let depth = 1;
    let first = true;
    while (reader.hasMore) {
      const code = reader.peekCode();
      if (skipTrivia(reader, this.buffer.pending, code)) continue;
      const c = reader.peek();
      if (c === "{") {
        this.punctuation();
        depth++;
      } else if (c === "}") {
        this.punctuation();
        if (--depth === 0) return;
      } else if (first && c === "/" && this.jsxBlockEnd()) {
        this.punctuation();
      } else {
        this.readCodeToken(code);
      }
      first = false;
    }
    fail(reader, start, "Unterminated JSX expression container");
  }

  private peekClosingTag(): string | undefined {
    const text = this.reader.str;
    const start = skipWhitespace(text, this.reader.offset + 2);
    if (text[start] === ">") return "";
    let index = start;
    while (identifierStart(identifierCodeAt(text, index))) {
      index = nameEnd(text, index, true);
      if (text[index] !== ".") {
        return text[skipWhitespace(text, index)] === ">" ? text.slice(start, index) : undefined;
      }
      index++;
    }
    return undefined;
  }

  private jsxChildren(): void {
    const reader = this.reader;
    while (true) {
      const start = snapshot(reader);
      while (reader.hasMore && reader.peek() !== "<" && reader.peek() !== "{") reader.readCode();
      if (reader.offset !== start.offset) {
        this.buffer.push(fragment(reader, start, TokenType.JSX_TEXT, reader.str.slice(start.offset, reader.offset)));
      }
      if (!reader.hasMore) fail(reader, start, "Unterminated JSX element");
      if (reader.peek() === "{") {
        this.jsxExpression();
      } else if (reader.str.charAt(reader.offset + 1) === "/") {
        const tag = this.peekClosingTag();
        const last = this.openTags.length - 1;
        if (tag !== undefined && tag !== this.openTags[last] && this.openTags.includes(tag)) return;
        this.punctuation();
        this.punctuation();
        this.skipWhitespace();
        if (reader.peek() !== ">") {
          this.jsxTag();
          this.skipWhitespace();
        }
        this.jsxExpectEnd("Expected '>' to close JSX closing tag");
        return;
      } else {
        this.jsxElement();
      }
    }
  }
}
