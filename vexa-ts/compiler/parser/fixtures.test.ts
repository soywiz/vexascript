import { parseSource } from "../pipeline/parse";
import { assert, describe, it, readdir, readFile } from "../test/expect";

const fixtures = new URL("../../../testFixtures/parity/parser/", import.meta.url);

describe("shared parser fixtures", async () => {
  for (const file of (await readdir(fixtures)).sort()) {
    if (!file.endsWith(".input")) continue;
    const name = file.slice(0, -".input".length);
    it(name, async () => {
      const [input, expected] = await Promise.all([
        readFile(new URL(file, fixtures), "utf8"),
        readFile(new URL(name + ".expected", fixtures), "utf8"),
      ]);
      const typescript = name.endsWith(".ts") || name.endsWith(".tsx");
      const parsed = parseSource(input, { language: typescript ? "typescript" : "vexa", jsx: name.endsWith(".tsx") });
      assert.equal(parsed.tokenizeError, null);
      assert.equal(parsed.fatalError, null);
      assert.deepEqual(parsed.parserIssues, []);
      assert.deepEqual(JSON.parse(JSON.stringify(parsed.ast)), JSON.parse(expected));
    });
  }
});
