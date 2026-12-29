import { Script, createContext } from "node:vm";
import { readFile } from "node:fs/promises";
import { assert } from "./expect";

const directory = new URL("../../../testFixtures/parity/runtime/", import.meta.url);

interface RuntimeCase {
  slug: string;
  title: string;
  targets: Array<"optimized" | "conservative">;
  go?: boolean;
  typescript?: boolean;
}

interface RuntimeFixture extends RuntimeCase {
  input: URL;
  expected: URL;
}

export async function runtimeFixtures(): Promise<RuntimeFixture[]> {
  const cases = JSON.parse(await readFile(new URL("cases.json", directory), "utf8")) as RuntimeCase[];
  return cases.map((fixture) => ({
    ...fixture,
    input: new URL(fixture.slug + ".input", directory),
    expected: new URL(fixture.slug + ".expected", directory),
  }));
}

export async function runJavaScriptFixture(code: string, expected: URL): Promise<void> {
  const logs: unknown[][] = [];
  const context = createContext({ console: { log: (...args: unknown[]) => logs.push(args) }, BigInt }, { microtaskMode: "afterEvaluate" });
  new Script(code).runInContext(context, { timeout: 5000 });
  const output = JSON.stringify(logs, (_key, value: unknown) => {
    if (typeof value === "bigint") return { $bigint: value.toString() };
    if (value === undefined) return { $undefined: true };
    return value;
  });
  assert.deepEqual(JSON.parse(output), JSON.parse(await readFile(expected, "utf8")));
}
