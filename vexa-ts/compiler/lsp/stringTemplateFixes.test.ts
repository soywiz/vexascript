import { describe, expect, it } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { readParitySource } from "../test/parityProtocol";
import { createAnalysisSession } from "./analysisSession";
import { createStringTemplateCodeActions } from "./stringTemplateFixes";

const URI = "file:///demo.vx";

function positionToOffset(text: string, position: { line: number; character: number }): number {
  let line = 0;
  let character = 0;

  for (let offset = 0; offset < text.length; offset += 1) {
    if (line === position.line && character === position.character) {
      return offset;
    }

    if (text[offset] === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
  }

  return text.length;
}

function applyEdit(
  text: string,
  edit: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }
): string {
  const start = positionToOffset(text, edit.range.start);
  const end = positionToOffset(text, edit.range.end);
  return `${text.slice(0, start)}${edit.newText}${text.slice(end)}`;
}

describe("string template quick fixes", () => {
  it("removes braces from a simple template interpolation", async () => {
    const source = await readParitySource("template-actions/remove-braces.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 24 }
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Remove braces from template interpolation");
    const edit = actions[0]?.edit?.changes?.[URI]?.[0];
    expect(edit?.newText).toBe("$name");
    expect(edit ? applyEdit(source, edit) : source).toBe("val message = `Hello, $name!`\n");
  });

  it("adds braces to a shorthand template interpolation", async () => {
    const source = await readParitySource("template-actions/add-braces.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 23 }
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Add braces to template interpolation");
    const edit = actions[0]?.edit?.changes?.[URI]?.[0];
    expect(edit?.newText).toBe("${name}");
    expect(edit ? applyEdit(source, edit) : source).toBe("val message = `Hello, ${name}!`\n");
  });

  it("does not offer a brace toggle for compound template expressions", async () => {
    const source = await readParitySource("template-actions/compound.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 27 }
    });

    expect(actions).toEqual([]);
  });

  it("does not offer brace removal in TypeScript files", async () => {
    const source = await readParitySource("template-actions/typescript.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: "file:///demo.ts",
      ast: session.ast,
      text: source,
      position: { line: 0, character: 26 }
    });

    expect(actions).toEqual([]);
  });

  it("converts string concatenation chains into template literals", async () => {
    const source = await readParitySource("template-actions/concatenate.input");

    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 2, character: 33 }
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Convert string concatenation to template literal");
    const edit = actions[0]?.edit?.changes?.[URI]?.[0];
    expect(edit?.newText).toBe("`Rectangle(${this.width}x${this.height})`");
    expect(edit ? applyEdit(source, edit) : source).toBe(dedent`
      class Rectangle {
        describe() {
          return \`Rectangle(\${this.width}x\${this.height})\`
        }
      }
      `
    );
  });

  it("escapes template-sensitive characters from string segments", async () => {
    const source = await readParitySource("template-actions/escaping.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 21 }
    });

    const edit = actions[0]?.edit?.changes?.[URI]?.[0];
    expect(edit?.newText).toBe("`a\\`${value}\\${b}`");
  });

  it("does not offer the fix for numeric addition", async () => {
    const source = await readParitySource("template-actions/numeric.input");
    const session = createAnalysisSession(source);
    const actions = createStringTemplateCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 18 }
    });

    expect(actions).toEqual([]);
  });
});
