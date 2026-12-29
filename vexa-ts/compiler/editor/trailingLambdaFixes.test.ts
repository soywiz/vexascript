import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it } from "../test/expect";
import { createAnalysisSession } from "./analysisSession";
import { createTrailingLambdaCodeActions } from "./trailingLambdaFixes";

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

function applyEdits(
  text: string,
  edits: { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }[]
): string {
  const ordered = [...edits].sort((a, b) => positionToOffset(text, b.range.start) - positionToOffset(text, a.range.start));
  let result = text;
  for (const edit of ordered) {
    const start = positionToOffset(result, edit.range.start);
    const end = positionToOffset(result, edit.range.end);
    result = `${result.slice(0, start)}${edit.newText}${result.slice(end)}`;
  }
  return result;
}

describe("trailing lambda quick fixes", () => {
  it("moves a sole lambda argument out of the parentheses", async () => {
    const source = await readParitySource("basic-actions/sole-lambda.input");
    const session = createAnalysisSession(source);
    const actions = createTrailingLambdaCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 25 }
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("Move lambda out of the call parentheses");
    const edits = actions[0]?.edit?.changes?.[URI] ?? [];
    expect(applyEdits(source, edits)).toBe("const result = run { resolve, reject -> resolve(1) }\n");
  });

  it("moves a lambda out of a new expression with a sole argument", async () => {
    const source = await readParitySource("basic-actions/constructor-lambda.input");
    const session = createAnalysisSession(source);
    const actions = createTrailingLambdaCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 30 }
    });

    expect(actions).toHaveLength(1);
    const edits = actions[0]?.edit?.changes?.[URI] ?? [];
    expect(applyEdits(source, edits)).toBe("const p = new Promise { resolve, reject -> resolve(1) }\n");
  });

  it("keeps the remaining arguments inside the parentheses", async () => {
    const source = await readParitySource("basic-actions/trailing-with-arguments.input");
    const session = createAnalysisSession(source);
    const actions = createTrailingLambdaCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 14 }
    });

    expect(actions).toHaveLength(1);
    const edits = actions[0]?.edit?.changes?.[URI] ?? [];
    expect(applyEdits(source, edits)).toBe("demo(1, 2) { a, b -> a + b }\n");
  });

  it("preserves sync and async modifiers when moving lambdas outside", async () => {
    const cases = [
      {
        source: await readParitySource("basic-actions/sync-lambda.input"),
        character: 15,
        expected: "demo(1) sync { it }\n"
      },
      {
        source: await readParitySource("basic-actions/async-lambda.input"),
        character: 13,
        expected: "demo async { await work() }\n"
      }
    ];

    for (const testCase of cases) {
      const session = createAnalysisSession(testCase.source);
      const actions = createTrailingLambdaCodeActions({
        uri: URI,
        ast: session.ast,
        text: testCase.source,
        position: { line: 0, character: testCase.character }
      });

      expect(actions).toHaveLength(1);
      const edits = actions[0]?.edit?.changes?.[URI] ?? [];
      expect(applyEdits(testCase.source, edits)).toBe(testCase.expected);
    }
  });

  it("does not offer the fix when the lambda is already trailing", async () => {
    const source = await readParitySource("basic-actions/already-trailing.input");
    const session = createAnalysisSession(source);
    const actions = createTrailingLambdaCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 14 }
    });

    expect(actions).toEqual([]);
  });

  it("does not offer the fix for a non-lambda last argument", async () => {
    const source = await readParitySource("basic-actions/non-lambda.input");
    const session = createAnalysisSession(source);
    const actions = createTrailingLambdaCodeActions({
      uri: URI,
      ast: session.ast,
      text: source,
      position: { line: 0, character: 6 }
    });

    expect(actions).toEqual([]);
  });
});
