import { Script } from "node:vm";
import "compiler/runtime/ecmascriptDeclarations";
import { typeToString } from "compiler/analysis/types";
import { compileSource, sourceRangeForAnalysisIssue } from "compiler/compile";
import { VEXA_DIAGNOSTIC_CODES as codes, classifySemanticDiagnosticMessage, mapAnalysisIssueCodeToDiagnosticCode } from "compiler/diagnosticCodes";
import { formatSource } from "compiler/formatting/formatter";
import { tokenize, type SourceRange } from "compiler/lexer/tokenizer";
import { transpile } from "compiler/runtime/transpile";
import { Identifier, VarStatement } from "compiler/syntax/ast";

interface Diagnostic {
  code: string;
  message: string;
  severity: string;
  range: number[];
}

export interface Snapshot {
  tokens?: unknown;
  ast?: unknown;
  issues: Diagnostic[];
  type?: string;
  code?: string;
  unchecked?: string;
  formatted?: string;
  stable: boolean;
}

export function inspect(source: string): Snapshot {
  const out: Snapshot = { issues: [], stable: false };
  function add(code: string, message: string, span?: SourceRange, severity = "error") {
    const range = span ? [span.start.line, span.start.column, span.end.line, span.end.column] : [0, 0, 0, 0];
    out.issues.push({ code, message, range, severity });
  }
  const artifacts = compileSource(source);
  const { ast, analysis, tokenizeError, fatalError } = artifacts;
  if (tokenizeError) {
    add(codes.TOKENIZE_ERROR, tokenizeError.message, tokenizeError.range);
    return out;
  }
  if (!ast || !analysis || fatalError) throw Error(fatalError ?? "Missing compilation artifacts");
  out.tokens = tokenize(source, { jsx: true });
  // The emitter lowers nested function bodies in place. Compare the public
  // parser representation on both sides, before either emission pass.
  out.ast = JSON.parse(JSON.stringify(ast));
  for (const issue of artifacts.parserIssues) add(codes.PARSER_ERROR, issue.message, issue.token?.range);
  if (out.issues.length) return out;
  out.formatted = formatSource(source);
  out.stable = out.formatted === formatSource(out.formatted);
  for (const issue of artifacts.semanticIssues) {
    const code = mapAnalysisIssueCodeToDiagnosticCode(issue.code) ??
      classifySemanticDiagnosticMessage(issue.message) ?? codes.SEMANTIC_ERROR;
    add(code, issue.message, sourceRangeForAnalysisIssue(issue), issue.severity);
  }
  if (out.issues.some(issue => issue.severity === "error")) return out;
  for (const node of ast.body) {
    if (node instanceof VarStatement && node.name instanceof Identifier && node.name.name === "answer" && node.initializer) {
      const type = analysis.getExpressionType(node.initializer);
      if (type) out.type = typeToString(type);
    }
  }
  const result = transpile(source, { compilationArtifacts: artifacts, emitSourceMap: false });
  const unchecked = transpile(source, { typeCheck: false, emitSourceMap: false });
  if (result.errors.length || unchecked.errors.length) throw Error([...result.errors, ...unchecked.errors].join("\n"));
  out.code = result.code;
  out.unchecked = unchecked.code;
  return out;
}

// Only execute the generator's closed expressions, never arbitrary workspace code.
export function execute(code: string, timeout = 250): unknown {
  return new Script(code + "\n;answer").runInNewContext(Object.create(null), {
    timeout, contextCodeGeneration: { strings: false, wasm: false }
  });
}
