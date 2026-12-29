import { describe, expect, it } from "./test/expect";
import {
  compileParsedSource,
  compileSource,
  formatParseIssue,
  formatSemanticIssue,
  sourceRangeForAnalysisIssue
} from "./compile";
import { parseSource } from "./parse";
import { readParitySource } from "./test/parityProtocol";
import { SourcePosition, SourceRange } from "./lexer/tokenizer";

describe("compileSource", () => {
  it("produces parse and semantic artifacts for valid source", () => {
    const source = "let a = 1\nlet b = a + 2\n";
    const artifacts = compileSource(source);

    expect(artifacts.ast).not.toBeNull();
    expect(artifacts.analysis).not.toBeNull();
    expect(artifacts.parserIssues).toEqual([]);
    expect(artifacts.semanticIssues).toEqual([]);
    expect(artifacts.tokenizeError).toBeNull();
    expect(artifacts.fatalError).toBeNull();
  });

  it("passes parser language options through compilation", () => {
    const artifacts = compileSource("export = value;", { language: "typescript" });

    expect(artifacts.ast).not.toBeNull();
    expect(artifacts.parserIssues).toEqual([]);
    expect(artifacts.analysis).not.toBeNull();
  });

  it("keeps parser issues and still runs semantic analysis on recovered ast", async () => {
    const source = await readParitySource("compiler/recovered.input");
    const artifacts = compileSource(source);

    expect(artifacts.ast).not.toBeNull();
    expect(artifacts.parserIssues.length).toBeGreaterThan(0);
    expect(artifacts.analysis).not.toBeNull();
    expect(artifacts.semanticIssues.map((issue) => issue.message)).toContain(
      "Undefined variable 'missing'"
    );
  });

  it("captures tokenize errors without ast/artifacts", () => {
    const artifacts = compileSource("\"unterminated");

    expect(artifacts.ast).toBeNull();
    expect(artifacts.analysis).toBeNull();
    expect(artifacts.tokenizeError).not.toBeNull();
    expect(artifacts.parserIssues).toEqual([]);
    expect(artifacts.semanticIssues).toEqual([]);
  });

  it("can reuse pre-parsed artifacts without reparsing", () => {
    const parsed = parseSource("let a = 1\nlet b = a + 2\n");
    const artifacts = compileParsedSource(parsed);

    expect(artifacts.ast).toBe(parsed.ast);
    expect(artifacts.analysis).not.toBeNull();
    expect(artifacts.parserIssues).toEqual([]);
    expect(artifacts.semanticIssues).toEqual([]);
  });

  it("formats parse and semantic issues with line/column", async () => {
    const source = await readParitySource("compiler/recovered.input");
    const artifacts = compileSource(source);

    const parseMessage = artifacts.parserIssues[0] ? formatParseIssue(artifacts.parserIssues[0]) : "";
    const semaMessage = artifacts.semanticIssues[0]
      ? formatSemanticIssue(artifacts.semanticIssues[0])
      : "";

    expect(parseMessage).toContain(" at ");
    expect(semaMessage).toContain(" at ");
  });

  it("materializes semantic issue ranges as nominal tokenizer instances", () => {
    const issue = compileSource("let value: string = 1\n").semanticIssues[0];
    expect(issue).toBeDefined();

    const range = issue ? sourceRangeForAnalysisIssue(issue) : undefined;
    expect(range instanceof SourceRange).toBe(true);
    expect(range?.start instanceof SourcePosition).toBe(true);
    expect(range?.end instanceof SourcePosition).toBe(true);
  });
});
