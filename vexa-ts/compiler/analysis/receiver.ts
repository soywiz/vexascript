import { ArrowFunctionExpression, CallExpression, Identifier, MemberExpression } from "compiler/syntax/ast";
import { TokenType } from "compiler/lexer/tokenizer";
import { type AnalysisType, ArrayType, FunctionType, NamedType, TupleType, UNKNOWN_TYPE } from "./types";
import { combineTypes } from "./typeOperations";

export function receiverLabelForCall(call: CallExpression): string {
  if (call.callee instanceof Identifier) {
    return (call.callee as Identifier).name;
  }
  if (call.callee instanceof MemberExpression) {
    const property = (call.callee as MemberExpression).property;
    if (property instanceof Identifier) return (property as Identifier).name;
  }
  return "receiver";
}

export function hasImplicitBraceLambdaParameter(arrow: ArrowFunctionExpression): boolean {
  if (arrow.parameters.length !== 1) return false;
  const parameter = arrow.parameters[0];
  return parameter !== undefined &&
    parameter.name instanceof Identifier &&
    (parameter.name as Identifier).name === "it" &&
    parameter.firstToken?.type === TokenType.SYMBOL &&
    parameter.firstToken.value === "{";
}

export function hasImplicitReceiverAlias(
  arrow: ArrowFunctionExpression,
  expectedFunctionType: FunctionType | null | undefined
): boolean {
  return hasImplicitBraceLambdaParameter(arrow) &&
    expectedFunctionType !== null &&
    expectedFunctionType !== undefined &&
    expectedFunctionType.parameters.every((parameter) => parameter.receiver === true);
}

export function extensionReceiverTypeArguments(objectType: AnalysisType, receiverName: string): AnalysisType[] {
  if (objectType instanceof ArrayType && receiverName === "Array") {
    return [objectType.elementType];
  }
  if (objectType instanceof TupleType && receiverName === "Array") {
    if (objectType.elements.length === 0) {
      return [UNKNOWN_TYPE];
    }
    return [objectType.elements.length === 1 ? objectType.elements[0]! : combineTypes(objectType.elements)];
  }
  if (objectType instanceof NamedType && objectType.name === receiverName) {
    return objectType.typeArguments ?? [];
  }
  return [];
}
