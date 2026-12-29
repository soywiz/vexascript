import { describe, expect, it } from "../test/expect";
import { MemberCompletionCache } from "./memberCompletionCache";
import { sourceWithCursor } from "../test/sourceWithCursor";

describe("member completion reuse", () => {
  const uri = "file:///workspace/main.vx";
  const { source, character } = sourceWithCursor("account.^^^name");

  it("does not restore an older list after invalidation or a later request", () => {
    const cache = new MemberCompletionCache();
    const first = cache.capture(uri, source, character);
    cache.invalidate();
    first([{ label: "old" }]);
    expect(cache.lookup(uri, source, character)).toBe(undefined);
    const second = cache.capture(uri, source, character);
    cache.capture(uri, source, character)([{ label: "new" }]);
    second([{ label: "stale" }]);
    expect(cache.lookup(uri, source, character)).toEqual([{ label: "new" }]);
  });

  it("recomputes ranged edits, unknown prefixes and non-identifier changes", () => {
    const cache = new MemberCompletionCache();
    const position = { line: 0, character };
    const edit = { newText: " + ", range: { start: position, end: position } };
    cache.capture(uri, source, character)([
      { label: "name" }, { label: "operator+", textEdit: edit },
      { label: "extra", additionalTextEdits: [edit] }
    ]);
    for (const prefix of ["o", "e", "x", "na()", "n\n"]) {
      expect(cache.lookup(uri, "account." + prefix, character + prefix.length)).toBe(undefined);
    }
    expect(cache.lookup(uri, "account.n", character + 1)).toEqual([{ label: "name" }]);
  });
});
