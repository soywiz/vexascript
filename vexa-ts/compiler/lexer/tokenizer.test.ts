import { assert, describe, it, readFile } from "../test/expect";
import { TokenizeError, TokenType, tokenize, visitTokens, type Token, type TokenizeOptions } from "./tokenizer";

const fixtures = new URL("../../../testFixtures/parity/lexer/", import.meta.url);

interface TokenizerFixture {
  slug: string;
  title: string;
  options?: TokenizeOptions;
}

function tokenizeFixture(input: string, options?: TokenizeOptions): unknown {
  try {
    return tokenize(input, options);
  } catch (error) {
    if (!(error instanceof TokenizeError)) throw error;
    return { message: error.message, range: error.range };
  }
}

describe("shared tokenizer fixtures", async () => {
  const cases = JSON.parse(await readFile(new URL("cases.json", fixtures), "utf8")) as TokenizerFixture[];
  for (const { slug, title, options } of cases) {
    it(title, async () => {
      const [input, expected] = await Promise.all([
        readFile(new URL(slug + ".input", fixtures), "utf8"),
        readFile(new URL(slug + ".expected", fixtures), "utf8"),
      ]);
      const tokens = tokenizeFixture(input, options);
      assert.equal(JSON.stringify(tokens), JSON.stringify(JSON.parse(expected)));
      if (Array.isArray(tokens)) {
        const visited: Token[] = [];
        visitTokens(input, options ?? {}, token => visited.push(token));
        assert.deepEqual(visited, tokens);
        assert.deepEqual(visited.map(token => token.template), tokens.map(token => token.template));
      }
    });
  }
});

describe("tokenizer", () => {
  it("tokenizes declaration-sized template literals as one exact segment", () => {
    const payload = "interface Example { value: string }\n".repeat(10_000);
    const tokens = tokenize("`" + payload + "`").map(({ type, value }) => ({ type, value }));
    assert.deepEqual(tokens, [
      { type: TokenType.STRING, value: payload },
      { type: TokenType.END_OF_FILE, value: "<eof>" },
    ]);
  });
});
