import {
  BinaryExpression, BlockStatement, CallExpression, Identifier, MemberExpression, NewExpression,
  NodeKind, ReturnStatement, UnaryExpression, VarStatement, type Expr, type Program, type Statement
} from "compiler/syntax/ast";
import { parseSource } from "compiler/parse";
import { walkAst } from "compiler/syntax/traversal";
import { DEFAULT_CANONICAL_SYNTAX, type CanonicalSyntax } from "compiler/project/canonicalSyntax";
import type { Analysis } from "compiler/analysis/Analysis";
import type { CodeAction, Range, TextEdit } from "vscode-languageserver/node.js";
import { CodeActionKind } from "./codeActionKinds";
import { comparePosition, nodeRange, rangeContains } from "./ranges";

// Only move a value evaluated first, unconditionally, in this statement.
// Descending into a callback, a short-circuited operand or a later argument
// would change when the expression runs and which bindings it sees.
function firstValue(statement: Statement): Expr | undefined {
  if (statement instanceof ReturnStatement) return statement.expression;
  if (statement instanceof VarStatement && !statement.declarations?.length && !statement.annotations?.length) {
    return statement.initializer;
  }
  return undefined;
}

function firstOperand(expr: Expr): Expr | undefined {
  return expr instanceof BinaryExpression && expr.operator !== "is" && expr.operator !== "|>"
    ? expr.left : undefined;
}

function movable(expr: Expr): boolean {
  let safe = true;
  walkAst(expr, node => {
    if (node instanceof Identifier && ["arguments", "this", "super", "eval"].includes(node.name) ||
        node instanceof UnaryExpression && ["await", "yield", "yield*", "go"].includes(node.operator) ||
        node.kind === NodeKind.ArrowFunctionExpression || node.kind === NodeKind.FunctionExpression ||
        node.kind === NodeKind.BlockStatement || node.kind === NodeKind.MatcherBindingPattern) safe = false;
  });
  return safe;
}

// Parentheses belong to their grouped expression in the source but can
// sit outside its AST token bounds. Never move a fragment with a lost bracket.
function completeExpression(source: string): boolean {
  if (!source.includes("(") && !source.includes(")")) return true;
  const parsed = parseSource("const extracted = " + source);
  return parsed.parserIssues.length === 0 && parsed.ast?.body.length === 1;
}

function selectedExpression(text: string, value: Expr, range: Range): string | undefined {
  const first = value.firstToken?.range.start;
  const last = value.lastToken?.range.end;
  if (!first || !last || first.line !== range.start.line || last.line !== range.end.line) return;
  const start = first.offset + range.start.character - first.column;
  const end = last.offset + range.end.character - last.column;
  if (start > first.offset || end < last.offset ||
      !/^[( \t]*$/.test(text.slice(start, first.offset)) || !/^[) \t]*$/.test(text.slice(last.offset, end))) return;
  const source = text.slice(start, end);
  return source.trim() === source && completeExpression(source) ? source : undefined;
}

function sameRange(a: Range | null, b: Range): boolean {
  return !!a && comparePosition(a.start, b.start) === 0 && comparePosition(a.end, b.end) === 0;
}

export function expressionRefactors(
  uri: string, text: string, ast: Program, analysis: Analysis | null, range: Range,
  syntax: CanonicalSyntax = DEFAULT_CANONICAL_SYNTAX
): CodeAction[] {
  if (!analysis || comparePosition(range.start, range.end) >= 0) return [];
  const actions: CodeAction[] = [];
  const add = (title: string, kind: string, ...edits: TextEdit[]) =>
    actions.push({ title, kind, edit: { changes: { [uri]: edits } } });
  const eol = text.includes("\r\n") ? "\r\n" : "\n";

  function inspect(body: Statement[]): void {
    for (const [index, statement] of body.entries()) {
      const span = nodeRange(statement);
      if (!span || !rangeContains(span, range) || !statement.firstToken) continue;
      const offset = statement.firstToken.range.start.offset;
      const indent = text.slice(offset - span.start.character, offset);
      if (indent.trim()) continue;
      const root = firstValue(statement);
      if (!root?.firstToken || !root.lastToken) continue;

      if (statement instanceof VarStatement && statement.name instanceof Identifier &&
          (statement.declarationKind === "const" || statement.declarationKind === "val") &&
          !statement.typeAnnotation && sameRange(nodeRange(statement.name), range)) {
        const next = body[index + 1];
        const refs = analysis!.getRenameRangesAt(range.start.line, range.start.character);
        if (!next?.firstToken || refs.length !== 2 || !movable(root)) continue;
        // A comment before the initializer would disappear with the binding.
        if (text.slice(offset, root.firstToken.range.start.offset).includes("/")) continue;
        const gap = text.slice(root.lastToken.range.end.offset, next.firstToken.range.start.offset);
        if (!/^[ \t]*;?[ \t]*\r?\n[ \t]*$/.test(gap)) continue;
        for (let use = firstValue(next); use; use = firstOperand(use)) {
          const ref = nodeRange(use);
          if (!(use instanceof Identifier) || !ref || !refs.some(site => sameRange(site, ref))) continue;
          const original = text.slice(root.firstToken.range.start.offset, root.lastToken.range.end.offset);
          if (!completeExpression(original)) continue;
          add("Inline variable", CodeActionKind.RefactorInline, {
            range: { start: { line: span.start.line, character: 0 }, end: { line: span.end.line + 1, character: 0 } },
            newText: ""
          }, { range: ref, newText: "(" + original + ")" });
        }
        continue;
      }

      for (let value: Expr | undefined = root; value; value = firstOperand(value)) {
        const original = selectedExpression(text, value, range);
        if (!original ||
            !(value instanceof BinaryExpression || value instanceof CallExpression || value instanceof NewExpression ||
              value instanceof MemberExpression || value instanceof UnaryExpression) || !movable(value)) continue;
        let name = "extracted";
        for (let i = 2; text.includes(name); i++) name = "extracted" + i;
        const insert = { start: span.start, end: span.start };
        add("Extract to variable", CodeActionKind.RefactorExtractVariable,
          { range: insert, newText: syntax.immutableDeclaration + " " + name + " = " + original + eol + indent },
          { range, newText: name });
        add("Extract to function", CodeActionKind.RefactorExtractFunction,
          { range: insert, newText: syntax.functionDeclaration + " " + name + "() => " + original + eol + indent },
          { range, newText: name + "()" });
        return;
      }
    }
  }

  // Top-level declarations in .vx are implicitly exported. Keep new names
  // local and only inline bindings whose entire scope is visible here.
  walkAst(ast, node => {
    if (node instanceof BlockStatement) inspect(node.body);
  });
  return actions;
}
