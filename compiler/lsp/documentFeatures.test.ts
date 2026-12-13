import { describe, expect, it } from "../test/expect";
import { parseFile } from "compiler/parser/parser";
import { tokenizeReader } from "compiler/parser/tokenizer";
import { buildAnalysisForSource } from "./analysisSession";
import { createDocumentHighlights, createFoldingRanges, createReferenceCodeLenses, createSelectionRanges, prepareCallHierarchy, createIncomingCalls, createOutgoingCalls } from "./documentFeatures";
import { readParitySource } from "../test/parityProtocol";

const parse = (source: string) => parseFile(tokenizeReader(source, { jsx: true }));

describe("LSP document features", () => {
  it("highlights a symbol declaration and its references", async () => {
    const analysis = buildAnalysisForSource(await readParitySource("document-features/plain-highlights.input"))!;
    expect(createDocumentHighlights(analysis, 1, 1)).toHaveLength(3);
  });

  it("keeps delegated variable highlights across nested functions and object shorthand", async () => {
    const source = await readParitySource("document-features/delegated-highlights.input");
    const { line, character } = { line: 4, character: 16 };
    const analysis = buildAnalysisForSource(source)!;

    const highlights = createDocumentHighlights(analysis, line, character);

    expect(highlights).toHaveLength(4);
    expect(highlights.every((highlight) => highlight.kind === 3)).toBe(true);
  });

  it("keeps implicit class-field highlights after the semantic response arrives", async () => {
    const source = await readParitySource("document-features/field-highlights.input");
    const { line, character } = { line: 7, character: 12 };
    const analysis = buildAnalysisForSource(source)!;

    const highlights = createDocumentHighlights(analysis, line, character);

    expect(highlights.map((highlight) => highlight.range.start)).toEqual([
      { line: 1, character: 10 },
      { line: 3, character: 8 },
      { line: 4, character: 4 },
      { line: 7, character: 9 }
    ]);
    expect(highlights.every((highlight) => highlight.kind === 3)).toBe(true);
  });

  it("creates folding ranges for multiline structural nodes", async () => {
    const ranges = createFoldingRanges(parse(await readParitySource("document-features/class-folding.input")));
    expect(ranges.map((range) => [range.startLine, range.endLine])).toContainEqual([0, 4]);
    expect(ranges.map((range) => [range.startLine, range.endLine])).toContainEqual([1, 3]);
  });

  it("creates folding ranges for multiline JSX tags and fragments", async () => {
    const ranges = createFoldingRanges(parse(await readParitySource("document-features/jsx-folding.input")));
    expect(ranges.map((range) => [range.startLine, range.endLine])).toContainEqual([1, 5]);
    expect(ranges.map((range) => [range.startLine, range.endLine])).toContainEqual([2, 4]);
    expect(ranges.map((range) => [range.startLine, range.endLine])).toContainEqual([6, 8]);
  });

  it("creates nested selection ranges", async () => {
    const selection = createSelectionRanges(parse(await readParitySource("document-features/selection.input")), [{ line: 0, character: 21 }])[0]!;
    expect(selection.parent).toBeDefined();
    expect(selection.range.start.line).toBe(0);
  });

  it("creates reference code lenses for top-level declarations", async () => {
    const source = await readParitySource("document-features/reference-lens.input");
    const lenses = createReferenceCodeLenses(parse(source), buildAnalysisForSource(source)!, "file:///test.vx");
    expect(lenses[0]?.command?.title).toBe("1 reference");
    expect(lenses[0]?.command?.command).toBe("vexa.showReferences");
  });

  it("builds same-document call hierarchy", async () => {
    const ast = parse(await readParitySource("document-features/call-hierarchy.input"));
    const target = prepareCallHierarchy(ast, "file:///test.vx", { line: 0, character: 5 })![0]!;
    const caller = prepareCallHierarchy(ast, "file:///test.vx", { line: 1, character: 5 })![0]!;
    expect(createOutgoingCalls(ast, "file:///test.vx", caller)[0]?.to.name).toBe("target");
    expect(createIncomingCalls(ast, "file:///test.vx", target)[0]?.from.name).toBe("caller");
  });
});
