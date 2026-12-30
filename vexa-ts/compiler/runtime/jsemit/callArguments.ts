import { declaredParameterNames } from "compiler/analysis/callParameters";
import { emitListElement, type Emitter } from "./emitter";
import { FunctionType } from "compiler/analysis/types";
import {
  BigIntLiteral, BooleanLiteral, CharacterLiteral, Expr, FloatLiteral, Identifier, IntLiteral, LongLiteral,
  NamedArgument, NodeKind, RegExpLiteral, StringLiteral
} from "compiler/syntax/ast";

function resolveCalleeParameterNames(e: Emitter, callee: Expr): string[] | null {
  const calleeType = e.expressionTypes?.get(callee);
  if (calleeType instanceof FunctionType) {
    return calleeType.parameters.map(parameter => parameter.name);
  }
  if (callee instanceof Identifier) {
    const declaration = e.callableDeclarations.get(callee.name);
    if (declaration) {
      const names = declaredParameterNames(declaration, e.callableDeclarations, e.classBases);
      if (names) return names;
    }
  }
  return null;
}

/**
 * Emits a call's argument list, reordering named arguments (`name: value`)
 * into the callee's positional parameter order. Positional arguments fill
 * parameters left to right; named arguments target the parameter sharing their
 * name; unfilled leading slots become `undefined`. When the parameter order
 * cannot be resolved, named argument values are emitted in written order.
 */
export function callArguments(e: Emitter, callee: Expr, args: Expr[]): string[] {
  const parameterNames = args.some(argument => argument instanceof NamedArgument)
    ? resolveCalleeParameterNames(e, callee)
    : null;
  const texts = args.map(argument => emitListElement(e, argument));
  if (!parameterNames?.length) return texts;
  const slots = parameterNames.map(() => -1);
  const extra: number[] = [];
  let position = 0;
  let last = -1;
  let canReorder = true;
  for (let i = 0; i < args.length; i++) {
    const argument = args[i]!;
    const index = argument instanceof NamedArgument ? parameterNames.indexOf(argument.name.name) : position++;
    const value = argument instanceof NamedArgument ? argument.value : argument;
    if (!(value instanceof IntLiteral || value instanceof FloatLiteral || value instanceof BigIntLiteral ||
      value instanceof LongLiteral || value instanceof CharacterLiteral || value instanceof StringLiteral ||
      value instanceof BooleanLiteral || value instanceof RegExpLiteral || value.kind === NodeKind.NullLiteral ||
      value.kind === NodeKind.UndefinedLiteral)) canReorder = false;
    if (index < 0 || index >= slots.length) {
      extra.push(i);
    } else {
      slots[index] = i;
      last = Math.max(last, index);
    }
  }
  const order = slots.slice(0, last + 1).concat(extra);
  // Evaluate effects in the caller (including await/yield and optional calls),
  // then permute only the resulting values.
  if (!canReorder && order.filter((i) => i >= 0).some((i, j) => i !== j)) {
    const values = order.map((i) => i < 0 ? "undefined" : `$$args[${i}]`);
    return [`...((...$$args) => [${values.join(", ")}])(${texts.join(", ")})`];
  }
  return order.map((i) => i < 0 ? "undefined" : texts[i]!);
}
