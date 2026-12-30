import { CallExpression, Expr, MemberExpression, NamedArgument, SpreadExpression } from "compiler/syntax/ast";
import { FunctionType } from "./types";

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
