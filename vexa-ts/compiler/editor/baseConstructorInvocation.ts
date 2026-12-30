import { ClassExpression, ClassStatement, type Program } from "compiler/syntax/ast";
import { findBestMatch } from "./nodeSearch";
import { comparePosition, containsPosition, nodeRange, rangeSize, tokenRange, type Position } from "./ranges";

/** The synthetic constructor invocation represented by `extends Base(...)`. */
export function baseConstructorInvocation(node: ClassStatement | ClassExpression) {
  if (!node.extendsType || !node.extendsArguments) return null;
  const calleeRange = nodeRange(node.extendsType);
  const closeRange = tokenRange(node.extendsArgumentsCloseParen);
  if (!calleeRange || !closeRange) return null;
  const range = { start: calleeRange.start, end: closeRange.end };
  return { callee: node.extendsType, args: node.extendsArguments, calleeRange, range };
}

export function findBaseConstructorInvocation(program: Program, position: Position) {
  return findBestMatch(program, node => {
    if (!(node instanceof ClassStatement) && !(node instanceof ClassExpression)) return null;
    const base = baseConstructorInvocation(node);
    if (!base || !containsPosition(base.calleeRange, position) || comparePosition(position, base.calleeRange.end) >= 0) return null;
    return { size: rangeSize(base.range), value: base };
  });
}
