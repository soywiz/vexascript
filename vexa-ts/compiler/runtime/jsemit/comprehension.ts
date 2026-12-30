import {
  type ArrayComprehension, ArrayHole, type ArrayLiteral, CallExpression, type Expr, ExprStatement,
  ForStatement, Identifier, IfStatement, MemberExpression, type Node, UnaryExpression
} from "compiler/syntax/ast";
import { someInFunction, unusedIdentifierName } from "compiler/syntax/traversal";
import { lowerComprehensionBody } from "./lowering";

export function array(
  node: ArrayLiteral,
  emitListElement: (element: Expr) => string,
  emitControlInitializer: (expression: Expr) => string
): string {
  if (node.elements.some(element => element instanceof IfStatement)) return emitControlInitializer(node);
  const elements = node.elements.map(emitListElement);
  const trailingComma = node.elements.at(-1) instanceof ArrayHole ? "," : "";
  return "[" + elements.join(", ") + trailingComma + "]";
}

export function comprehension(
  node: ArrayComprehension,
  generatedName: string,
  autoAwaited: ReadonlySet<Node>,
  emitListElement: (element: Expr) => string,
  emitForStatement: (loop: ForStatement) => string
): string {
  const name = unusedIdentifierName(node, generatedName);
  const items = unusedIdentifierName(node, "$$items");
  const source = emitListElement(node.iterable);
  const append = lowerComprehensionBody(node, value => new ExprStatement(new CallExpression(
    new MemberExpression(new Identifier(name), new Identifier("push"), false), [value]
  )));
  const loop = emitForStatement(new ForStatement(append, undefined, "of", node.iterator, new Identifier(items)));
  const body = `(${items}) => { const ${name} = []; ${loop} return ${name}; })(${source})`;
  const suspends = someInFunction(node.body, part =>
    part instanceof UnaryExpression && part.operator === "await" || autoAwaited.has(part)
  );
  return suspends ? `(await (async ${body})` : `(${body}`;
}
