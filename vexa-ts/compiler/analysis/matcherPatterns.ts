import { ArrayLiteral, BinaryExpression, Expr, Identifier, MatcherBindingPattern, NodeKind, ObjectLiteral, RegExpLiteral } from "compiler/syntax/ast";

export type PrimitiveMatcherKind = "string" | "number" | "boolean" | "bigint";

/** Maps VexaScript primitive type names to their shared runtime representation. */
export function primitiveMatcherKind(typeName: string): PrimitiveMatcherKind | null {
  switch (typeName) {
    case "string":
      return "string";
    case "int":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "long":
    case "bigint":
      return "bigint";
    default:
      return null;
  }
}

export function isStructuralMatcherPattern(pattern: Expr): boolean {
  return (pattern instanceof BinaryExpression && (pattern.matcherCombinator === true || pattern.matcherRelational === true)) ||
    pattern instanceof ObjectLiteral ||
    pattern instanceof ArrayLiteral ||
    pattern instanceof RegExpLiteral ||
    pattern instanceof MatcherBindingPattern ||
    (pattern instanceof Identifier && primitiveMatcherKind(pattern.name) !== null) ||
    pattern.kind === NodeKind.IntLiteral ||
    pattern.kind === NodeKind.CharacterLiteral ||
    pattern.kind === NodeKind.FloatLiteral ||
    pattern.kind === NodeKind.BigIntLiteral ||
    pattern.kind === NodeKind.LongLiteral ||
    pattern.kind === NodeKind.StringLiteral ||
    pattern.kind === NodeKind.BooleanLiteral ||
    pattern.kind === NodeKind.NullLiteral ||
    pattern.kind === NodeKind.UndefinedLiteral;
}
