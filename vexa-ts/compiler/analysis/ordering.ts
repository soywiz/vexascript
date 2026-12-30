import { BinaryExpression, Identifier, OverloadableOperator } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import type { AnalysisIssue } from "./model";

export function checkOperatorArity(
  issues: AnalysisIssue[], name: Identifier, operator: OverloadableOperator, arity: number
): void {
  let requirement: string | undefined;
  switch (operator) {
    case "[]":
      if (arity < 1) requirement = "at least one parameter";
      break;
    case "[]=":
      if (arity < 2) requirement = "at least two parameters";
      break;
    case "+":
    case "-":
      if (arity > 1) requirement = "at most one parameter";
      break;
    default:
      if (arity !== 1) requirement = "exactly one parameter";
  }
  if (requirement) issues.push({ message: `Operator '${operator}' must declare ${requirement}`, node: name });
}

export function isOrderingComparisonOperator(operator: BinaryExpression["operator"]): boolean {
  return (
    operator === "<" ||
    operator === ">" ||
    operator === "<=" ||
    operator === ">=" ||
    operator === "<=>"
  );
}

export function binaryOperatorNode(binary: BinaryExpression): Node {
  const token = binary.operatorToken;
  if (!token) {
    return binary;
  }
  const diagnosticNode = new BinaryExpression(binary.operator, binary.left, binary.right, token);
  diagnosticNode.firstToken = token;
  diagnosticNode.lastToken = token;
  return diagnosticNode;
}
