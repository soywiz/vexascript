import { BinaryExpression, IntLiteral, type Node, type Program } from "compiler/syntax/ast";
import { walkAst } from "compiler/syntax/traversal";
import type { AnalysisIssue } from "./model";
import { type AnalysisType, typeToString } from "./types";

function integerDivisionLiteral(node: IntLiteral): string {
  return `${node.value}${node.explicitInt ? "i" : ""}`;
}

export function loweringWarnings(
  program: Program,
  expressionTypes: ReadonlyMap<Node, AnalysisType>
): AnalysisIssue[] {
  const warnings: AnalysisIssue[] = [];
  walkAst(program, (node) => {
    if (!(node instanceof BinaryExpression) || (node.operator !== "\\" && node.operator !== "/")) return;
    if (!(node.left instanceof IntLiteral) || !(node.right instanceof IntLiteral)) return;
    if (node.operator === "/" && (!node.left.explicitInt || !node.right.explicitInt)) return;
    if (node.right.value === 0 || Math.trunc(node.left.value / node.right.value) !== 0) return;
    const expressionType = expressionTypes.get(node);
    if (!expressionType || typeToString(expressionType) !== "int") return;

    const fractionalHint = node.operator === "/"
      ? "convert either operand to number if a fractional result is intended"
      : "use / if a fractional result is intended";
    const message = `Integer literal division ${integerDivisionLiteral(node.left)} ${node.operator} ${integerDivisionLiteral(node.right)} truncates to 0; ` +
      fractionalHint;
    warnings.push({ message, node, severity: "warning" });
  });
  return warnings;
}
