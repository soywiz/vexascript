import { BinaryExpression, Identifier, OverloadableOperator } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import type { AnalysisIssue } from "./model";
import { isIntEnumLikeType } from "./enum";
import type { TypeChecker } from "./TypeChecker";
import { type AnalysisType, BuiltinType, NamedType, UnionType, isUnknownType } from "./types";
import { isNumericFamilyType, isStringLikeType } from "./typeClassifiers";

// The caller has already tried direct overloads and comparisons derived from operator<=>.
export function checkOrderingComparison(
  checker: TypeChecker, operator: BinaryExpression["operator"], left: AnalysisType, right: AnalysisType
): boolean {
  if (!isOrderingComparisonOperator(operator) ||
      isUncheckableComparisonOperand(checker, left) || isUncheckableComparisonOperand(checker, right)) {
    return false;
  }
  const category = orderingCategory(checker, left);
  return category === null || category !== orderingCategory(checker, right);
}

// An unconstrained operand postpones checking. Within a union every live member must be orderable.
function isUncheckableComparisonOperand(checker: TypeChecker, type: AnalysisType): boolean {
  return isUnknownType(type) || (type instanceof BuiltinType && type.name === "any") ||
    (type instanceof NamedType && checker.isActiveTypeParameter(type.name));
}

type OrderingCategory = "numeric" | "string" | "date";

function orderingCategory(checker: TypeChecker, type: AnalysisType): OrderingCategory | null {
  const expanded = checker.expandTypeAliases(type);
  if (expanded instanceof UnionType) {
    let category: OrderingCategory | null = null;
    for (const member of expanded.types) {
      if (member instanceof BuiltinType && member.name === "never") continue;
      const current = orderingCategory(checker, member);
      if (!current || (category && category !== current)) return null;
      category = current;
    }
    return category;
  }
  if (expanded instanceof NamedType && expanded.name === "Date") return "date";
  if (isStringLikeType(expanded)) return "string";
  if (isNumericFamilyType(expanded) || isIntEnumLikeType(checker, expanded)) return "numeric";
  return null;
}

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
