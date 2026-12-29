import { readFile } from "node:fs/promises";
import { describe, expect, it } from "../test/expect";
import { transpile } from "./transpile";
import { runtimeFixtures, runJavaScriptFixture } from "../test/runtimeFixtures";

describe("runtime integration", async () => {
  for (const fixture of await runtimeFixtures()) {
    it(fixture.title, async () => {
      const source = await readFile(fixture.input, "utf8");
      if (fixture.typescript) {
        const ts = await import("typescript");
        const reference = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
        await runJavaScriptFixture(reference.outputText, fixture.expected);
      }
      for (const target of fixture.targets) {
        const result = transpile(source, { target });
        expect(result.errors).toEqual([]);
        await runJavaScriptFixture(result.code, fixture.expected);
        if (fixture.typescript) {
          const tsMode = transpile(source, { target, parserOptions: { language: "typescript" }, typeCheck: false });
          expect(tsMode.errors).toEqual([]);
          expect(tsMode.code).toEqual(result.code);
        }
      }
    });
  }
});
