import { readFile } from "node:fs/promises";

export const semanticFixtureRoot = new URL("../../../testFixtures/parity/semantics/", import.meta.url);

export function readSemanticFixtureSource(name: string): Promise<string> {
  return readFile(new URL(name + ".input", semanticFixtureRoot), "utf8");
}
