import { forLoop } from "./control";
import { emitControlInitializer, emitListElement, type Emitter } from "./emitter";
import { lowerComprehensionBody } from "./lowering";
import { nextGeneratedSymbol } from "./optionalAssignment";
import {
  type ArrayComprehension, ArrayHole, ArrayLiteral, CallExpression, ExprStatement, ForStatement, Identifier,
  IfStatement, MemberExpression, UnaryExpression
} from "compiler/syntax/ast";
import { someInFunction, unusedIdentifierName } from "compiler/syntax/traversal";

export function array(e: Emitter, node: ArrayLiteral): string {
  if (node.elements.some(element => element instanceof IfStatement)) return emitControlInitializer(e, node);
  const elements = node.elements.map(element => emitListElement(e, element));
  const trailingComma = node.elements.at(-1) instanceof ArrayHole ? "," : "";
  return "[" + elements.join(", ") + trailingComma + "]";
}

export function comprehension(e: Emitter, node: ArrayComprehension): string {
  const name = unusedIdentifierName(node, nextGeneratedSymbol(e, "$$comprehension"));
  const items = unusedIdentifierName(node, "$$items");
  const source = emitListElement(e, node.iterable);
  const append = lowerComprehensionBody(node, value => new ExprStatement(new CallExpression(
    new MemberExpression(new Identifier(name), new Identifier("push"), false), [value]
  )));
  const loop = forLoop(e, new ForStatement(append, undefined, "of", node.iterator, new Identifier(items)));
  const body = `(${items}) => { const ${name} = []; ${loop} return ${name}; })(${source})`;
  const suspends = someInFunction(node.body, part =>
    part instanceof UnaryExpression && part.operator === "await" || e.autoAwaitExpressions.has(part)
  );
  return suspends ? `(await (async ${body})` : `(${body}`;
}
