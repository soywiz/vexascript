import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "compiler/parse";
import { inspect, execute } from "./compiler";
import { checkTypescript } from "./oracle";

test("probes AST, types, recovery and both emission modes", () => {
  const valid = inspect("const x: number = 4\nconst answer = x + 3");
  assert.deepEqual(valid.issues, []);
  assert.equal(valid.type, "number");
  assert.ok(valid.stable && valid.ast && valid.tokens);
  assert.equal(valid.code, valid.unchecked);
  assert.equal(execute(valid.code!), 7);
  const bad = inspect("const answer: string = 4");
  assert.equal(bad.issues[0]?.code, "MYL2002");
  assert.equal(bad.code, undefined);
  assert.equal(inspect("val x = (1 + )").issues[0]?.code, "MYL1000");
  assert.equal(inspect('val x = "').issues[0]?.code, "MYL1001");
});

test("runs generated code with a deadline and without Node globals", () => {
  assert.equal(execute("const answer = typeof process"), "undefined");
  assert.throws(() => execute("while (true) {}", 30), /timed out/);
});

test("TypeScript independently checks each input even when names repeat", () => {
  const results = checkTypescript(["const answer = 1", "const answer: string = 1", "const answer = false"]);
  assert.deepEqual(results.map(r => r.errors), [[], [2322], []]);
  assert.deepEqual(results.map(r => r.type), ["number", "string", "boolean"]);
});

test("uses emitted precedence for wrapped addition and multiplication", () => {
  const product = inspect("const answer = 4 * (2i * 3i)");
  assert.equal(product.code, "const answer = 4 * Math.imul(2, 3);");
  const sum = inspect("const answer = 1i + (2i + 3i)");
  assert.equal(sum.code, "const answer = 1 + (2 + 3 | 0) | 0;");
  const bitwise = inspect("const answer = 1i | (2i + 3i)");
  assert.equal(bitwise.code, "const answer = 1 | (2 + 3 | 0);");
});

test("captures the parser AST before match lowering rewrites the subject arrow", () => {
  const source = "val answer = match (1 + 1) { 2 -> 42; else -> 0 }";
  const parsed = JSON.stringify(parseSource(source).ast);
  const snapshot = inspect(source);
  assert.equal(execute(snapshot.code!), 42);
  assert.equal(JSON.stringify(snapshot.ast), parsed);
});
