import { basename, dirname, relative } from "compiler/utils/path";
import type { EmittedProgramStatement } from "./emitter";

const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function mapStatement(lines: number[], line: number, segment: EmittedProgramStatement): void {
  const { statement, emitted } = segment;
  const start = statement.firstToken?.range.start.line ?? 0;
  const end = statement.lastToken?.range.end.line ?? start;
  const count = emitted.split("\n").length;
  for (let i = 0; i < count; i++) lines[line + i] = Math.min(start + i, end);
  if (count > 1) lines[line + count - 1] = end;
}

export function appendSourceLines(lines: number[], segment: EmittedProgramStatement): void {
  const emitted = segment.emitted;
  let line = lines.length;
  mapStatement(lines, line, segment);
  // Blocks join each child with newlines. Locate the exact emitted fragment
  // in order, even when two statements are identical or one contains another.
  let offset = 0;
  for (const child of segment.blockStatements ?? []) {
    if (!child.emitted || !child.statement.firstToken) continue;
    const index = emitted.indexOf("\n" + child.emitted + "\n", offset);
    if (index < 0) continue;
    line += emitted.slice(offset, index + 1).split("\n").length - 1;
    offset = index + 1;
    mapStatement(lines, line, child);
  }
}

function appendVLQ(output: string, value: number): string {
  let unsigned = value < 0 ? -value * 2 + 1 : value * 2;
  while (unsigned >= 32) {
    output += digits[32 + (unsigned % 32)];
    unsigned = Math.floor(unsigned / 32);
  }
  return output + digits[unsigned];
}

export function sourceMap(input: string | undefined, output: string | undefined, source: string, lines: readonly number[]): string {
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
    file: basename(output ?? "output.js"),
    sources: [input && output ? relative(dirname(output), input) : basename(input ?? "input.vx")],
    sourcesContent: [source],
    names: [],
    mappings
  });
}
