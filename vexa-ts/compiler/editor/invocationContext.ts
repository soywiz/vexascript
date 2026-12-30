import {
  AnnotationApplication, ArrowFunctionExpression, CallExpression, ClassExpression, ClassStatement,
  FunctionExpression, NamedArgument, NewExpression, type Expr, type Node, type Program
} from "compiler/syntax/ast";
import { findBestMatch } from "./nodeSearch";
import { comparePosition, containsPosition, nodeRange, rangeSize, type NodeRange, type Position } from "./ranges";
import { baseConstructorInvocation } from "./baseConstructorInvocation";

export interface InvocationContext {
  callee: Expr;
  arguments: Expr[];
  activeParameter: number;
  kind: "call" | "new" | "base" | "annotation";
}

function argumentIndexAtPosition(args: Expr[], position: Position): number {
  const index = args.findIndex(argument => {
    const range = nodeRange(argument);
    return range && comparePosition(position, range.end) <= 0;
  });
  return index < 0 ? args.length : index;
}

function invocationContextForNode(node: Node, position: Position) {
  let callee: Expr;
  let args: Expr[];
  let range: NodeRange | null;
  let kind: InvocationContext["kind"];
  if (node instanceof ClassStatement || node instanceof ClassExpression) {
    const base = baseConstructorInvocation(node);
    if (!base) return null;
    ({ callee, args, range } = base);
    kind = "base";
  } else if (node instanceof CallExpression || node instanceof NewExpression || node instanceof AnnotationApplication) {
    callee = node instanceof AnnotationApplication ? node.name : node.callee;
    args = node.args ?? [];
    range = nodeRange(node);
    kind = node instanceof AnnotationApplication ? "annotation" : node instanceof NewExpression ? "new" : "call";
  } else {
    return null;
  }
  if (!range || !containsPosition(range, position)) return null;
  const calleeRange = nodeRange(callee);
  if (!calleeRange || comparePosition(position, calleeRange.end) <= 0) return null;
  if ((kind === "base" || node.lastToken?.value === ")") && comparePosition(position, range.end) >= 0) return null;
  for (const argument of args) {
    const value = argument instanceof NamedArgument ? argument.value : argument;
    if (!(value instanceof ArrowFunctionExpression) && !(value instanceof FunctionExpression)) continue;
    const body = nodeRange(value.body);
    if (body && containsPosition(body, position)) return null;
  }
  const activeParameter = argumentIndexAtPosition(args, position);
  return { size: rangeSize(range), value: { callee, arguments: args, activeParameter, kind } };
}

export function findInvocationContext(program: Program, line: number, character: number): InvocationContext | null {
  const position = { line, character };
  return findBestMatch(program, node => invocationContextForNode(node, position));
}

export function argumentParameterIndex(context: InvocationContext, parameterNames: string[]): number {
  const argument = context.arguments[context.activeParameter];
  if (argument instanceof NamedArgument) {
    const index = parameterNames.indexOf(argument.name.name);
    if (index >= 0) return index;
  }
  return context.activeParameter;
}
