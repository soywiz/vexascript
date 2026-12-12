import { readFile } from "node:fs/promises";
import { describe, expect, it } from "../test/expect";
import { transpile } from "./transpile";
import { runtimeFixtures, runJavaScriptFixture } from "../test/runtimeFixtures";

describe("runtime integration", async () => {
  for (const fixture of await runtimeFixtures()) {
    it(fixture.title, async () => {
      const source = await readFile(fixture.input, "utf8");
      for (const target of fixture.targets) {
        const result = transpile(source, { target });
        expect(result.errors).toEqual([]);
        await runJavaScriptFixture(result.code, fixture.expected);
      }
    });
  }
});
