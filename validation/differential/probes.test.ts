import { test } from "node:test";
import assert from "node:assert/strict";
import { probe } from "./probes";

test("isolates stuck cases and restarts the compiler on the next request", async () => {
  const child = probe<string>(process.execPath, ["-e", `
    process.stdin.on("data", line => { if (!line.includes("hang")) process.stdout.write(line); });
  `], 500);
  try {
    assert.equal(await child.query("before"), "before");
    await assert.rejects(child.query("hang"), /timeout/);
    assert.equal(await child.query("after"), "after");
  } finally {
    child.close();
  }
});
