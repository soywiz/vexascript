import { readFile } from "node:fs/promises";

export function readSemanticTokenFixture(name: string): Promise<string> {
  return readFile(new URL("../../../testFixtures/parity/semantic-tokens/" + name, import.meta.url), "utf8");
}
