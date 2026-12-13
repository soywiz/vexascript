import { Token } from "./token";
import { Reader } from "./collection";

class Parser {
  constructor(public readonly reader: Reader<Token>) {}
  parse(): string {
    const token = this.reader.read();
    if (!token || token.kind !== 1) return "missing";
    return token.label;
  }
}

export function readLabel(): string {
  const tokens: Reader<number> = new Reader([new Token(1, "ok")]);
  return new Parser(tokens).parse();
}
