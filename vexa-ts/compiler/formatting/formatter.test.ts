import { assert, describe, it, readdir, readFile } from "../test/expect";
import { formatSource } from "./formatter";

const fixtures = new URL("../../../testFixtures/parity/formatter/", import.meta.url);

describe("shared formatter fixtures", async () => {
  for (const file of (await readdir(fixtures)).sort()) {
    if (!file.endsWith(".input")) continue;
    const name = file.slice(0, -".input".length);
    it(name, async () => {
      const [input, expected] = await Promise.all([
        readFile(new URL(file, fixtures), "utf8"),
        readFile(new URL(name + ".expected", fixtures), "utf8"),
      ]);
      assert.equal(formatSource(input), expected);
      assert.equal(formatSource(expected), expected, "Formatting must be idempotent");
    });
  }
});
