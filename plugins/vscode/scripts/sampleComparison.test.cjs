const assert = require("node:assert/strict");
const { it } = require("node:test");
const { commonSource } = require("./sampleComparison.cjs");

it("uses the same source for both editors and preserves example strings", () => {
  const source = [
    'import type { User } from "./models.vx"',
    'export async fun read(): Promise<string> {',
    '  val label = "fun val .vx"',
    '  return label',
    '}'
  ].join("\n");
  assert.equal(commonSource(source), [
    'import type { User } from "./models"',
    'export async function read(): Promise<string> {',
    '  const label = "fun val .vx"',
    '  return label',
    '}'
  ].join("\n"));
  assert.equal(commonSource('const value = "read.vx"'), 'const value = "read.vx"');
});
