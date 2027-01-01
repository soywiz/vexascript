import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, fingerprint } from "./compare";
import type { Trial } from "./generator";

const trial: Trial = { seed: 1, source: "const answer = 1", family: "scalar", expected: 1, validity: "valid" };
const ok = { type: "number", code: trial.source, unchecked: trial.source, issues: [], stable: true, formatted: trial.source };
test("checks shared failures even if implementations agree", () => {
  assert.deepEqual(compare(trial, ok, ok, { type: "number", errors: [] }), []);
  const broken = { ...ok, stable: false, type: "string" };
  const faults = compare(trial, broken, broken, { type: "number", errors: [] });
  assert.ok(faults.includes("ts.stability") && faults.includes("go.stability"));
  assert.ok(faults.includes("ts.oracleType") && faults.includes("go.oracleType"));
  assert.ok(compare({ ...trial, validity: "invalid" }, ok, ok).includes("go.acceptedInvalid"));
});
test("keeps every affected surface and distinguishes different diagnostic spans", () => {
  const bad = { ...ok, formatted: "x", code: "x", ast: { body: [] } };
  assert.deepEqual(compare(trial, ok, bad).sort(), ["ast", "code", "formatted", "go.unchecked"].sort());
  const issue = { message: "Bad", range: [0, 0, 0, 3], code: "MYL1000", severity: "error" };
  const invalid = { ...trial, validity: "invalid" as const };
  assert.deepEqual(compare(invalid, { issues: [issue], stable: false },
    { issues: [{ ...issue, range: [0, 0, 0, 5] }], stable: false }), ["issues[0].range[3]"]);
});

test("keeps reductions in the original diagnostic class", () => {
  const err = { message: "Bad", range: [0, 0, 0, 3], code: "MYL1000", severity: "error" };
  const failed = { issues: [err], stable: false };
  assert.notEqual(fingerprint(failed), fingerprint({ ...failed, issues: [{ ...err, code: "MYL2004" }] }));
  assert.notEqual(fingerprint(failed), fingerprint({ ...failed, issues: [{ ...err, message: "Expected ']'" }] }));
  assert.equal(fingerprint(failed), fingerprint({ ...failed, issues: [{ ...err, range: [1, 0, 1, 3] }] }));
  assert.notEqual(fingerprint(ok), fingerprint({ ...ok, code: "", unchecked: "", formatted: "" }));
});

test("allows the exact TypeScript literal or its base but never an unrelated literal", () => {
  const oracle = { type: "number", exact: "42", errors: [] };
  const literal = { ...ok, type: "42" };
  assert.deepEqual(compare(trial, literal, literal, oracle), []);
  assert.deepEqual(compare(trial, ok, ok, oracle), []);
  assert.ok(compare(trial, ok, { ...ok, type: "43" }, oracle).includes("go.oracleType"));
});
