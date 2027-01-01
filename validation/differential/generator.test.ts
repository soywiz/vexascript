import { strict as assert } from "node:assert";
import { test } from "node:test";
import { evaluate, generate, loadCorpus } from "./generator";
import { minimize, mismatch } from "./reduce";

test("replays generated inputs by seed without relying on the previous trial", async () => {
  const corpus = await loadCorpus();
  const cases = Array.from({ length: 256 }, (_, seed) => generate(seed, corpus));
  for (const [seed, trial] of cases.entries()) assert.deepEqual(generate(seed, corpus), trial);
  assert.equal(new Set(cases.map(item => item.source)).size, cases.length);
  for (const family of ["scalar", "generic", "class", "invalid", "mutation", "pipeline", "recovery"]) {
    assert.ok(cases.some(item => item.family === family), family);
  }
  assert.ok(cases.some(item => item.oracle));
  assert.ok(cases.some(item => item.source.includes("map")));
});

test("reduces a failure by lines and tokens while preserving its category", async () => {
  const source = "val unused = 11\nval actual = bad(1 + 2)\nval other = 3";
  const minimal = await minimize(source, async text => /\bbad\(.*\)/.test(text));
  assert.equal(minimal, "bad()");
});

test("identifies the first nested mismatch independent of JSON property order", () => {
  assert.equal(mismatch({ a: 1, b: null }, { b: null, a: 1 }), undefined);
  assert.equal(mismatch({ a: [1, { n: 1 }] }, { a: [1, { n: 2 }] }), "a[1].n");
  assert.equal(mismatch({ a: [] }, { a: [1] }), "a.length");
  assert.equal(mismatch({ a: 1 }, { a: 1, b: 2 }), "b");
});

test("uses signed int arithmetic only when both operands are int", () => {
  const x = { op: "<<" as const, left: 1, right: 30 };
  assert.deepEqual(evaluate({ op: "*", left: x, right: x }, 0), { int: true, value: 0 });
  assert.deepEqual(evaluate({ op: "+", left: x, right: 2147483648 }, 0), { int: false, value: 3221225472 });
  assert.deepEqual(evaluate({ test: 1, yes: x, no: 3 }, 2), { int: false, value: 1073741824 });
});
