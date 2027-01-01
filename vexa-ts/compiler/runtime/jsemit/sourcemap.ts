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
  let line = lines.length;
  if (segment.synthetic) {
    for (const _ of segment.emitted.split("\n")) lines.push(-1);
    return;
  }
  mapStatement(lines, line, segment);
  if (!segment.blockStatements?.length) return;
  const emitted = "\n" + segment.emitted + "\n";
  line--;
  // Blocks join each child with newlines. Locate the exact emitted fragment
  // in order, even when two statements are identical or one contains another.
  let offset = 0;
  for (const child of segment.blockStatements) {
    const { firstToken, lastToken } = child.statement;
    if (!child.emitted || !firstToken) continue;
    // Keep the enclosing location for compiler-generated branches whose
    // synthetic condition follows the last source token of the body.
    if (lastToken && lastToken.range.end.offset < firstToken.range.start.offset) continue;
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

export interface SourceMapSection {
  path: string;
  source: string;
  lines: readonly number[];
  offset: number;
}

export function sourceMap(input: string | undefined, output: string | undefined, source: string, lines: readonly number[]): string {
  const path = input && output ? input : basename(input ?? "input.vx");
  const target = input && output ? output : basename(output ?? "output.js");
  return encodeSourceMap(target, [{ path, source, lines, offset: 0 }], false);
}

// Offsets count complete generated lines. A one-field segment stops the
// previous source from spilling into the bundle runtime and module wrappers.
export function encodeSourceMap(output: string, sections: readonly SourceMapSection[], bundle: boolean): string {
  let mappings = "";
  let generated = 0;
  let previousSource = 0;
  let previousLine = 0;
  const sources: string[] = [];
  const sourcesContent: string[] = [];
  for (const section of sections) {
    const index = sources.length;
    sources.push(relative(dirname(output), section.path));
    sourcesContent.push(section.source);
    for (let i = 0; i < section.lines.length; i++) {
      const line = bundle ? section.lines[i]! : Math.max(0, section.lines[i]!);
      if (line < 0) continue;
      const delta = section.offset + i - generated;
      if (delta > 1 && mappings) mappings += ";A" + ";".repeat(delta - 1);
      else mappings += ";".repeat(delta);
      mappings = appendVLQ(mappings + "A", index - previousSource);
      mappings = appendVLQ(mappings, line - previousLine) + "A";
      previousSource = index;
      previousLine = line;
      generated = section.offset + i;
    }
  }
  if (mappings && bundle) mappings += ";A;";
  return JSON.stringify({ version: 3, file: basename(output), sources, sourcesContent, names: [], mappings });
}
