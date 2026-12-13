const enum Kind { String, Number }

class Token {
  constructor(public readonly kind: Kind, public readonly label: string) {}
}

class Reader<T> {
  constructor(public readonly items: T[]) {}
  read(): T | undefined {
    return this.items[0];
  }
}

class Parser {
  constructor(public readonly reader: Reader<Token>) {}
  parse(): string {
    const token = this.reader.read();
    if (!token || token.kind !== Kind.Number) return "missing";
    return token.label;
  }
}

export function readLabel(): string {
  return new Parser(new Reader([new Token(Kind.Number, "ok")])).parse();
}
