import { basename } from "compiler/utils/path";

const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function appendVLQ(output: string, value: number): string {
  let unsigned = value < 0 ? -value * 2 + 1 : value * 2;
  while (unsigned >= 32) {
    output += digits[32 + (unsigned % 32)];
    unsigned = Math.floor(unsigned / 32);
  }
  return output + digits[unsigned];
}

export function sourceMap(input: string, output: string, source: string, lines: readonly number[]): string {
  let mappings = "";
  let previous = 0;
  for (const sourceLine of lines) {
    if (mappings) mappings += ";";
    const line = Math.max(0, sourceLine);
    // Generated column, source index and source column all have zero deltas.
    mappings = appendVLQ(mappings + "AA", line - previous) + "A";
    previous = line;
  }
  return JSON.stringify({
    version: 3,
    file: basename(output),
    sources: [basename(input)],
    sourcesContent: [source],
    names: [],
    mappings
  });
}
