import { BinaryExpression } from "compiler/syntax/ast";
import type { TypeChecker } from "./TypeChecker";
import { NamedType, type AnalysisType } from "./types";
import { isIntType } from "./typeClassifiers";

export function isIntEnumLikeType(checker: TypeChecker, type: AnalysisType): boolean {
  if (isIntType(type)) return true;
  if (!(type instanceof NamedType)) return false;
  const declaration = checker.enumStatementsByName.get(type.name);
  return !!declaration && isIntType(checker.enumUnderlyingValueType(declaration));
}

export abstract class EnumResolvedValue {}

export class ConstantIntEnumResolvedValue extends EnumResolvedValue {
  constructor(readonly value: number) {
    super();
  }
}

export class ConstantStringEnumResolvedValue extends EnumResolvedValue {
  constructor(readonly value: string) {
    super();
  }
}

export class ComputedIntEnumResolvedValue extends EnumResolvedValue {}

export class ComputedStringEnumResolvedValue extends EnumResolvedValue {}

export class InvalidEnumResolvedValue extends EnumResolvedValue {}

export function foldEnumInteger(
  operator: BinaryExpression["operator"],
  left: EnumResolvedValue,
  right: EnumResolvedValue
): EnumResolvedValue | null {
  if (!(left instanceof ConstantIntEnumResolvedValue) || !(right instanceof ConstantIntEnumResolvedValue)) {
    return null;
  }
  const leftValue = left.value;
  const rightValue = right.value;
  let value: number;
  switch (operator) {
    case "+":
      value = leftValue + rightValue;
      break;
    case "-":
      value = leftValue - rightValue;
      break;
    case "*":
      value = leftValue * rightValue;
      break;
    case "/":
      value = (leftValue / rightValue) | 0;
      break;
    case "\\":
      value = (leftValue / rightValue) | 0;
      break;
    case "%":
      value = leftValue % rightValue;
      break;
    case "<<":
      value = leftValue << rightValue;
      break;
    case ">>":
      value = leftValue >> rightValue;
      break;
    case ">>>":
      value = leftValue >>> rightValue;
      break;
    case "&":
      value = leftValue & rightValue;
      break;
    case "|":
      value = leftValue | rightValue;
      break;
    case "^":
      value = leftValue ^ rightValue;
      break;
    default:
      return null;
  }
  return Number.isFinite(value)
    ? new ConstantIntEnumResolvedValue(value)
    : new InvalidEnumResolvedValue();
}
