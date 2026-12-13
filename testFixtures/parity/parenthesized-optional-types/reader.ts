class Token {
  constructor(public readonly label: string) {}
}

class Reader {
  parse() {
    return this.read(new Token("ok"));
  }

  private read(token: (Token) | undefined): string {
    return token?.label ?? "none";
  }
}

export function readLabel(): string {
  return new Reader().parse();
}
