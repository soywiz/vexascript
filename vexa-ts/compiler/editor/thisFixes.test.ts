import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it } from "../test/expect";
import { createAnalysisSession } from "./analysisSession";
import { createThisCodeActions } from "./thisFixes";

describe("this quick fixes", () => {
  it("adds this. to an implicit instance member reference", async () => {
    const source = await readParitySource("basic-actions/this-add.input");
    const { line, character } = {"line": 4, "character": 13};

    const session = createAnalysisSession(source);
    const actions = createThisCodeActions({
      uri: "file:///demo.vx",
      ast: session.ast,
      analysis: session.analysis,
      position: { line, character }
    });

    expect(actions.map((action) => action.title)).toContain("Add 'this.' to 'value'");
    const edit = actions.find((action) => action.title === "Add 'this.' to 'value'")?.edit?.changes?.["file:///demo.vx"]?.[0];
    expect(edit?.newText).toBe("this.");
  });

  it("does not add this. to a class member declaration", async () => {
    const source = await readParitySource("basic-actions/this-declaration.input");
    const { line, character } = {"line": 1, "character": 4};

    const session = createAnalysisSession(source);
    const actions = createThisCodeActions({
      uri: "file:///demo.vx",
      ast: session.ast,
      analysis: session.analysis,
      position: { line, character }
    });

    expect(actions.map((action) => action.title)).not.toContain("Add 'this.' to 'value'");
  });

  it("does not add this. to a local declaration", async () => {
    const source = await readParitySource("basic-actions/this-local.input");
    const { line, character } = {"line": 4, "character": 10};

    const session = createAnalysisSession(source);
    const actions = createThisCodeActions({
      uri: "file:///demo.vx",
      ast: session.ast,
      analysis: session.analysis,
      position: { line, character }
    });

    expect(actions.map((action) => action.title)).not.toContain("Add 'this.' to 'value'");
  });

  it("removes this. when unqualified lookup still resolves to the same member", async () => {
    const source = await readParitySource("basic-actions/this-remove.input");
    const { line, character } = {"line": 4, "character": 18};

    const session = createAnalysisSession(source);
    const actions = createThisCodeActions({
      uri: "file:///demo.vx",
      ast: session.ast,
      analysis: session.analysis,
      position: { line, character }
    });

    expect(actions.map((action) => action.title)).toContain("Remove 'this.' from 'value'");
    const edit = actions.find((action) => action.title === "Remove 'this.' from 'value'")?.edit?.changes?.["file:///demo.vx"]?.[0];
    expect(edit?.newText).toBe("");
  });

  it("does not remove this. when a local binding would shadow the member", async () => {
    const source = await readParitySource("basic-actions/this-shadowed.input");
    const { line, character } = {"line": 5, "character": 18};

    const session = createAnalysisSession(source);
    const actions = createThisCodeActions({
      uri: "file:///demo.vx",
      ast: session.ast,
      analysis: session.analysis,
      position: { line, character }
    });

    expect(actions.map((action) => action.title)).not.toContain("Remove 'this.' from 'value'");
  });
});
