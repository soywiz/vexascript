import { assert, describe, it, readdir, readFile } from "../test/expect";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { createAnalysisSession } from "./analysisSession";
import { createMatchConditionalCodeActions } from "./matchConditionalFixes";

const fixtures = new URL("../../../testFixtures/parity/match-actions/", import.meta.url);
const uri = "file:///demo.vx";

describe("shared match and if-chain quick fixes", async () => {
  for (const file of (await readdir(fixtures)).sort()) {
    if (!file.endsWith(".input")) continue;
    const name = file.slice(0, -".input".length);
    it(name, async () => {
      const [input, expected] = await Promise.all([
        readFile(new URL(file, fixtures), "utf8"),
        readFile(new URL(name + ".expected", fixtures), "utf8"),
      ]);
      const cursor = sourceWithCursor(input);
      const session = createAnalysisSession(cursor.source);
      assert.ok(session.ast);
      const actions = createMatchConditionalCodeActions({
        uri,
        ast: session.ast,
        text: cursor.source,
        position: { line: cursor.line, character: cursor.character },
      });
      assert.deepEqual(actions, JSON.parse(expected));
    });
  }
});
