import { CommaExpression, Expr, MemberExpression } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import { type AnalysisType, UNKNOWN_TYPE } from "./types";
import { removeNullishFromType } from "./typeOperations";
import type { TypeChecker } from "./TypeChecker";

function computedMemberIndexArguments(member: MemberExpression): Expr[] {
  return member.property instanceof CommaExpression
    ? (member.property as CommaExpression).expressions
    : [member.property];
}

export function computedMemberIndexArgumentTypes(
  checker: TypeChecker,
  member: MemberExpression,
  singlePropertyType?: AnalysisType
): AnalysisType[] {
  const indexArguments = computedMemberIndexArguments(member);
  if (indexArguments.length === 1 && indexArguments[0] === member.property && singlePropertyType) {
    return [singlePropertyType];
  }
  return indexArguments.map((argument: Expr): AnalysisType =>
    checker.expressionTypes.get(argument as unknown as Node) ?? UNKNOWN_TYPE
  );
}

export function hasIndexOperatorCandidates(checker: TypeChecker, left: Expr, operator: "[]" | "[]="): boolean {
  if (!(left instanceof MemberExpression)) {
    return false;
  }
  const member = left as MemberExpression;
  if (!member.computed) {
    return false;
  }
  const rawObjectType = checker.expressionTypes.get(member.object as unknown as Node) ?? UNKNOWN_TYPE;
  const objectType = member.nonNullAsserted === true ? removeNullishFromType(rawObjectType) : rawObjectType;
  return checker.hasOperatorOverloadCandidates(operator, objectType);
}
