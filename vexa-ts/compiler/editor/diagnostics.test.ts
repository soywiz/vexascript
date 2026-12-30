import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { parseFile } from "compiler/syntax/parser";
import { tokenizeReader } from "compiler/lexer/tokenizer";
import { TextDocument } from "vscode-languageserver-textdocument";
import { createAnalysisSession } from "./analysisSession";
import { collectDiagnostics, collectDiagnosticsFromSession, createDocumentDiagnosticReport } from "./diagnostics";
import { VEXA_DIAGNOSTIC_CODES } from "./diagnosticCodes";

function diagnosticsFor(source: string) {
  const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
  return collectDiagnostics(source, (offset) => doc.positionAt(offset));
}

describe("lsp diagnostics", () => {
  it("only flags explicit any types, including nested type arguments", async () => {
    const source = await readParitySource("unused-imports/any-types.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const warnings = diagnosticsFor(source).filter(item => item.code === VEXA_DIAGNOSTIC_CODES.STYLE_AVOID_ANY);
    expect(warnings.map(item => doc.offsetAt(item.range.start))).toEqual([
      source.indexOf("any = 1"), source.indexOf("any>")
    ]);
    expect(warnings.map(item => doc.getText(item.range))).toEqual(["any", "any"]);
  });

  it("keeps semantic analysis enabled after recoverable parser errors", async () => {
    const source = await readParitySource("local-diagnostics/keeps-semantic-analysis-enabled-after-recoverable-parser-errors.input");

    const diagnostics = diagnosticsFor(source);
    const parserMessages = diagnostics
      .filter((diagnostic) => diagnostic.source === "vexa-ls")
      .map((diagnostic) => diagnostic.message);
    const semanticMessages = diagnostics
      .filter((diagnostic) => diagnostic.source === "vexa-sema")
      .map((diagnostic) => diagnostic.message);

    expect(parserMessages).toContain("Expected identifier in variable declaration");
    expect(semanticMessages).toContain("Undefined variable 'missing'");
    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.PARSER_ERROR)
    ).toBe(true);
    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.UNDEFINED_VARIABLE)
    ).toBe(true);
  });

  it("reports an unclosed nested JSX element at its opening tag", async () => {
    const source = await readParitySource("local-diagnostics/reports-an-unclosed-nested-jsx-element-at-its-opening-tag.input");
    const diagnostic = diagnosticsFor(source).find((item) =>
      item.message === "JSX element <div> is missing closing tag </div>"
    );

    expect(diagnostic?.code).toBe(VEXA_DIAGNOSTIC_CODES.PARSER_ERROR);
    expect(diagnostic?.range.start).toEqual({ line: 3, character: 6 });
    expect(diagnostic?.range.end).toEqual({ line: 3, character: 7 });
  });

  it("uses precomputed semantic issues from the analysis session", () => {
    const source = "let ok = missing\n";
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const session = createAnalysisSession(source);

    expect(session.semanticIssues.map((issue) => issue.message)).toContain(
      "Undefined variable 'missing'"
    );
    if (session.analysis) {
      session.analysis.getIssues = () => {
        throw new Error("diagnostics should not recompute analysis issues");
      };
    }

    const diagnostics = collectDiagnosticsFromSession(session, source, (offset) =>
      doc.positionAt(offset)
    );

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      "Undefined variable 'missing'"
    );
  });

  it("deduplicates repeated diagnostics with the same range, code, and message", () => {
    const source = "let ok = missing\n";
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const session = createAnalysisSession(source);
    const duplicate = session.semanticIssues[0];
    if (!duplicate) {
      throw new Error("Expected at least one semantic issue");
    }
    session.semanticIssues.push(duplicate);

    const diagnostics = collectDiagnosticsFromSession(session, source, (offset) =>
      doc.positionAt(offset)
    );
    const undefinedVariableDiagnostics = diagnostics.filter(
      (diagnostic) =>
        diagnostic.code === VEXA_DIAGNOSTIC_CODES.UNDEFINED_VARIABLE &&
        diagnostic.message === "Undefined variable 'missing'"
    );

    expect(undefinedVariableDiagnostics).toHaveLength(1);
  });

  it("assigns a semantic diagnostic code to duplicate switch defaults", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/assigns-a-semantic-diagnostic-code-to-duplicate-switch-defaults.input"));

    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.DUPLICATE_SWITCH_DEFAULT)
    ).toBe(true);
  });

  it("marks every duplicate class variable with a semantic diagnostic code", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/marks-every-duplicate-class-variable-with-a-semantic-diagnostic-code.input"));
    const duplicateDiagnostics = diagnostics.filter(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.DUPLICATE_CLASS_VARIABLE
    );

    expect(duplicateDiagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      "Duplicate class variable 'title'",
      "Duplicate class variable 'title'"
    ]);
    expect(duplicateDiagnostics.map((diagnostic) => diagnostic.range.start)).toEqual([
      { line: 1, character: 6 },
      { line: 2, character: 6 }
    ]);
  });

  it("assigns a semantic diagnostic code to switch case fallthrough", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/assigns-a-semantic-diagnostic-code-to-switch-case-fallthrough.input"));

    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.SWITCH_CASE_FALLTHROUGH)
    ).toBe(true);
  });

  it("assigns distinct return diagnostic codes at the nearest source locations", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/assigns-distinct-return-diagnostic-codes-at-the-nearest-source-locations.input"));

    const missingPath = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.NOT_ALL_CODE_PATHS_RETURN
    );
    const wrongType = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.RETURN_TYPE_MISMATCH
    );
    const missingValue = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.RETURN_VALUE_REQUIRED
    );

    expect(missingPath?.range.start).toEqual({ line: 0, character: 9 });
    expect(wrongType?.range.start).toEqual({ line: 4, character: 2 });
    expect(missingValue?.range.start).toEqual({ line: 7, character: 2 });
  });

  it("anchors return type mismatch diagnostics on the return keyword", async () => {
    const source = await readParitySource("local-diagnostics/anchors-return-type-mismatch-diagnostics-on-the-return-keyword.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.RETURN_TYPE_MISMATCH
    );

    expect(diagnostic?.message).toBe("Type 'string' is not assignable to return type 'Promise<number>'");
    expect(diagnostic?.range.start).toEqual(doc.positionAt(source.indexOf("return")));
  });

  it("anchors member-call arity diagnostics on the member name", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/anchors-member-call-arity-diagnostics-on-the-member-name.input")
    );

    const missingArgument = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.CALL_TOO_FEW_ARGUMENTS
    );

    expect(missingArgument?.range.start).toEqual({ line: 1, character: 7 });
  });

  it("anchors call argument mismatch diagnostics on the whole argument expression", async () => {
    const source = await readParitySource("local-diagnostics/anchors-call-argument-mismatch-diagnostics-on-the-whole-argument-expression.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.CALL_ARGUMENT_TYPE_MISMATCH
    );

    const startOffset = source.lastIndexOf("produce()");
    const endOffset = startOffset + "produce()".length;
    expect(diagnostic?.message).toBe(
      "Argument 1 of type 'int' is not assignable to parameter 'value' of type 'string'"
    );
    expect(diagnostic?.range.start).toEqual(doc.positionAt(startOffset));
    expect(diagnostic?.range.end).toEqual(doc.positionAt(endOffset));
  });

  it("assigns a semantic diagnostic code to missing parameter type annotations", async () => {
    const source = await readParitySource("local-diagnostics/assigns-a-semantic-diagnostic-code-to-missing-parameter-type-annotations.input");

    const diagnostics = diagnosticsFor(source);
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.MISSING_PARAMETER_TYPE
    );

    expect(diagnostic?.message).toBe("Parameter 'props' must declare an explicit type annotation");
    expect(diagnostic?.range.start).toEqual({ line: 0, character: 9 });
  });

  it("requires override for project-owned ambient base members", () => {
    const source = dedent`
      class Demo extends Component {
        fun onCollider(other: ViewNode) {
        }
      }
      `;
    const ambientDeclarations = parseFile(tokenizeReader(dedent`
      class ViewNode {}
      class Component {
        fun onCollider(other: ViewNode) {}
      }
      `)).body;
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const session = createAnalysisSession(source, { ambientDeclarations });
    const diagnostics = collectDiagnosticsFromSession(session, source, (offset) =>
      doc.positionAt(offset)
    );

    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.MISSING_OVERRIDE_MODIFIER
    );

    expect(diagnostic?.message).toBe(
      "Member 'onCollider' must be declared with 'override' because it overrides a member from a base class or interface"
    );
    expect(diagnostic?.severity).toBe(2);
    expect(diagnostic?.range.start).toEqual({ line: 1, character: 6 });
  });

  it("warns about missing override for imported base members", () => {
    const source = dedent`
      class Demo extends Component {
        fun onCollider(other: ViewNode) {
        }
      }
      `;
    const externalDeclarations = parseFile(tokenizeReader(dedent`
      class ViewNode {}
      class Component {
        fun onCollider(other: ViewNode) {}
      }
      `)).body;
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const session = createAnalysisSession(source, { externalDeclarations });
    const diagnostics = collectDiagnosticsFromSession(session, source, (offset) =>
      doc.positionAt(offset)
    );

    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.MISSING_OVERRIDE_MODIFIER
    );

    expect(diagnostic?.message).toBe(
      "Member 'onCollider' must be declared with 'override' because it overrides a member from a base class or interface"
    );
    expect(diagnostic?.severity).toBe(2);
    expect(diagnostic?.range.start).toEqual({ line: 1, character: 6 });
  });

  it("anchors unknown extension receiver types on the receiver type name", async () => {
    const source = await readParitySource("local-diagnostics/anchors-unknown-extension-receiver-types-on-the-receiver-type-name.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const unknownTypeDiagnostics = diagnostics.filter(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.UNKNOWN_TYPE
    );

    const receiverOffset = source.indexOf("Container.addTo");
    const parameterOffset = source.indexOf("Container)", receiverOffset);
    expect(unknownTypeDiagnostics.map((item) => item.message)).toContain(
      "Unknown type 'Container'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter"
    );
    expect(unknownTypeDiagnostics.some((item) => item.range.start.line === doc.positionAt(receiverOffset).line
      && item.range.start.character === doc.positionAt(receiverOffset).character
      && item.range.end.line === doc.positionAt(receiverOffset + "Container".length).line
      && item.range.end.character === doc.positionAt(receiverOffset + "Container".length).character)).toBe(true);
    expect(unknownTypeDiagnostics.some((item) => item.range.start.line === doc.positionAt(parameterOffset).line
      && item.range.start.character === doc.positionAt(parameterOffset).character
      && item.range.end.line === doc.positionAt(parameterOffset + "Container".length).line
      && item.range.end.character === doc.positionAt(parameterOffset + "Container".length).character)).toBe(true);
  });

  it("anchors unknown nested generic types on the missing type name", async () => {
    const source = await readParitySource("local-diagnostics/anchors-unknown-nested-generic-types-on-the-missing-type-name.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.UNKNOWN_TYPE
    );

    const startOffset = source.indexOf("HTMLInputElement2");
    expect(diagnostic?.message).toBe(
      "Unknown type 'HTMLInputElement2'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter"
    );
    expect(diagnostic?.range.start).toEqual(doc.positionAt(startOffset));
    expect(diagnostic?.range.end).toEqual(doc.positionAt(startOffset + "HTMLInputElement2".length));
  });

  it("anchors unknown generic base types on the base name only", async () => {
    const source = await readParitySource("local-diagnostics/anchors-unknown-generic-base-types-on-the-base-name-only.input");
    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.UNKNOWN_TYPE
    );

    const startOffset = source.indexOf("InputHTMLAttributes2");
    expect(diagnostic?.message).toBe(
      "Unknown type 'InputHTMLAttributes2<string>'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter"
    );
    expect(diagnostic?.range.start).toEqual(doc.positionAt(startOffset));
    expect(diagnostic?.range.end).toEqual(doc.positionAt(startOffset + "InputHTMLAttributes2".length));
  });

  it("assigns a semantic diagnostic code when yield appears outside generator functions", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/assigns-a-semantic-diagnostic-code-when-yield-appears-outside-generator-functions.input")
    );

    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.YIELD_OUTSIDE_GENERATOR)
    ).toBe(true);
  });

  it("anchors undefined operator diagnostics on the operator token", async () => {
    const source = await readParitySource("local-diagnostics/anchors-undefined-operator-diagnostics-on-the-operator-token.input");

    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) => item.code === VEXA_DIAGNOSTIC_CODES.OPERATOR_NOT_DEFINED
    );

    expect(diagnostic?.message).toBe("Operator '/' is not defined for types 'unknown' and 'Point'");
    expect(diagnostic?.range.start).toEqual(doc.positionAt(source.indexOf("/")));
  });

  it("anchors nullable member-access diagnostics on the access dot", async () => {
    const source = await readParitySource("local-diagnostics/anchors-nullable-member-access-diagnostics-on-the-access-dot.input");

    const doc = TextDocument.create("file:///demo.vx", "vexa", 1, source);
    const diagnostics = collectDiagnostics(source, (offset) => doc.positionAt(offset));
    const diagnostic = diagnostics.find(
      (item) =>
        item.message === "Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'"
    );
    const expectedDotOffset = source.indexOf(".querySelector(\"test\")");

    expect(diagnostic?.range.start).toEqual(doc.positionAt(expectedDotOffset));
    expect(diagnostic?.range.end).toEqual(doc.positionAt(expectedDotOffset + 1));
  });

  it("creates a full document diagnostic report from a session", async () => {
    const source = await readParitySource("local-diagnostics/creates-a-full-document-diagnostic-report-from-a-session.input");
    const session = createAnalysisSession(source);
    const doc = TextDocument.create("file:///demo.vx", "vexa", 7, source);

    const report = createDocumentDiagnosticReport(session, source, (offset) => doc.positionAt(offset), "7");

    expect(report.kind).toBe("full");
    if (report.kind === "full") {
      expect(report.resultId).toBe("7");
      expect(
        report.items.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.YIELD_OUTSIDE_GENERATOR)
      ).toBe(true);
    }
  });

  it("does not report missing return diagnostics for ambient class methods", async () => {
    const diagnostics = diagnosticsFor(await readParitySource("local-diagnostics/does-not-report-missing-return-diagnostics-for-ambient-class-methods.input")
    );

    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.NOT_ALL_CODE_PATHS_RETURN)
    ).toBe(false);
  });

  it("assigns readonly-reassignment diagnostic code for const/val writes", async () => {
    const source = await readParitySource("local-diagnostics/assigns-readonly-reassignment-diagnostic-code-for-const-val-writes.input");

    const diagnostics = diagnosticsFor(source);
    expect(
      diagnostics.some((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.READONLY_REASSIGNMENT)
    ).toBe(true);
  });

  it("tags unused imported bindings as unnecessary so the editor can fade them", async () => {
    const source = await readParitySource("local-diagnostics/tags-unused-imported-bindings-as-unnecessary-so-the-editor-can-fade-them.input");

    const diagnostics = diagnosticsFor(source);
    const unusedImport = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.STYLE_UNUSED_IMPORT
    );

    expect(unusedImport?.message).toBe("Imported symbol 'readdir' is never used.");
    expect(unusedImport?.range.start).toEqual({ line: 0, character: 19 });
    expect(unusedImport?.range.end).toEqual({ line: 0, character: 26 });
    expect(unusedImport?.tags).toEqual([1]);
  });

  it("does not report parser or semantic diagnostics for keyof, typeof, and indexed access types", async () => {
    const source = await readParitySource("local-diagnostics/does-not-report-parser-or-semantic-diagnostics-for-keyof-typeof-and-indexed-access-types.input");

    expect(diagnosticsFor(source)).toEqual([]);
  });

  it("assigns typed implements diagnostic codes and metadata", async () => {
    const source = await readParitySource("local-diagnostics/assigns-typed-implements-diagnostic-codes-and-metadata.input");

    const diagnostics = diagnosticsFor(source);
    const incompatible = diagnostics.find(
      (diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.IMPLEMENTS_INCOMPATIBLE_MEMBER
    );
    expect(incompatible).toBeDefined();
    expect(incompatible?.data).toEqual({
      className: "Map",
      interfaceName: "Reader",
      memberName: "say",
      actualType: "(a: string) => void",
      expectedType: "(a: number) => void"
    });
  });
});
