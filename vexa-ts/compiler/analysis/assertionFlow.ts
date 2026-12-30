import type { TypeChecker } from "./TypeChecker";
import { CallExpression, Expr, MemberExpression, NamedArgument, SpreadExpression } from "compiler/syntax/ast";
import { type AnalysisType, FunctionType, NamedType, isUnknownType } from "./types";

export function callNarrowingTarget(
  call: CallExpression,
  calleeType: FunctionType,
  targetName: string
): Expr | null {
  if (targetName === "this") {
    return call.callee instanceof MemberExpression
      ? (call.callee as MemberExpression).object
      : null;
  }

  const parameterIndex = calleeType.parameters.findIndex((parameter) => parameter.name === targetName);
  if (parameterIndex < 0) {
    return null;
  }
  const parameter = calleeType.parameters[parameterIndex]!;
  const argument = call.args.find((candidate, index) =>
    candidate instanceof NamedArgument
      ? ((candidate as NamedArgument).name.name === targetName)
      : index === parameterIndex && !call.args.some((other) => other instanceof NamedArgument)
  );
  if (!argument) {
    return null;
  }
  return argument instanceof NamedArgument
    ? (argument as NamedArgument).value
    : parameter.rest === true && argument instanceof SpreadExpression
      ? (argument as SpreadExpression).argument
      : argument;
}

export function assertionTypesOverlap(checker: TypeChecker, source: AnalysisType, target: AnalysisType): boolean {
  // Assignment allows unresolved type parameters. Their bounds can still rule out an assertion.
  const from = checker.resolveConstrainedNamedExpressionType(null, source) ?? source;
  const to = checker.resolveConstrainedNamedExpressionType(null, target) ?? target;
  if (checker.isTypeAssignable(from, to) || checker.isTypeAssignable(to, from)) return true;
  if (!(target instanceof NamedType)) return false;
  const bound = checker.indexedTypeBound(target.name);
  return bound !== null && !isUnknownType(bound) && checker.isTypeAssignable(bound, source);
}
