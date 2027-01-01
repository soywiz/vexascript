import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../../vexa-ts/cli/io";
import { compare } from "./compare";
import { execute, inspect, type Snapshot } from "./compiler";
import type { Trial } from "./generator";
import { checkTypescript } from "./oracle";
import { probe } from "./probes";

test("mapped types, constraints, discriminants and overloads agree with TypeScript", async context => {
  const cases: Omit<Trial, "family" | "seed">[] = JSON.parse(await readFile(
    new URL("../../testFixtures/parity/compiler/advanced.json", import.meta.url), "utf8"));
  const oracles = checkTypescript(cases.map(item => item.source));
  let native: ReturnType<typeof probe<Snapshot>> | undefined;
  if (process.env["VEXA_GO"]) {
    const dir = await mkdtemp(join(tmpdir(), "vexa-types-"));
    const binary = join(dir, process.platform === "win32" ? "probe.exe" : "probe");
    context.after(async () => {
      native?.close();
      await rm(dir, { recursive: true, force: true });
    });
    await runCommand("go", ["build", "-o", binary, "./validation/differential/native"]);
    native = probe<Snapshot>(binary, []);
  }
  for (const [seed, item] of cases.entries()) {
    // Both differential probes send JSON. AST class fields that are
    // undefined in memory do not appear in the wire format.
    const ts: Snapshot = JSON.parse(JSON.stringify(inspect(item.source)));
    const go = native ? await native.query(item.source) : ts;
    const differences = compare({ ...item, seed, family: "advanced" }, ts, go, oracles[seed]);
    assert.deepEqual(differences, [], item.source);
    if (item.validity === "valid") assert.equal(execute(ts.code!), item.expected, item.source);
  }
});
