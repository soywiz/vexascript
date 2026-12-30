import type { BinaryExpression } from "compiler/syntax/ast";
import { type AnalysisType, BuiltinType, UnknownType, UNKNOWN_TYPE, builtinType } from "./types";
import { isBigIntType, isLongType, isPrimitiveLikeOperatorType, isStringLikeType } from "./typeClassifiers";
import { isNumberLikeType } from "./typeDisplay";
import { isIntEnumLikeType } from "./enum";
import type { TypeChecker } from "./TypeChecker";

const bitwise = new Set(["<<", ">>", ">>>", "&", "|", "^"]);
const arithmetic = new Set(["+", "-", "*", "/", "\\", "%", "**", ...bitwise]);

export function checkArithmetic(
  operator: BinaryExpression["operator"],
  left: AnalysisType,
  right: AnalysisType,
  result: AnalysisType
): boolean {
  if (!(result instanceof UnknownType) || !arithmetic.has(operator)) return false;
  if (left instanceof UnknownType && isPrimitiveLikeOperatorType(right)) return false;
  if (right instanceof UnknownType && isPrimitiveLikeOperatorType(left)) return false;
  return true;
}

export function inferArithmeticType(
  checker: TypeChecker,
  operator: BinaryExpression["operator"],
  left: AnalysisType,
  right: AnalysisType
): AnalysisType | undefined {
  if (!arithmetic.has(operator)) return undefined;
  if (operator === "+" && (isStringLikeType(left) || isStringLikeType(right))) return builtinType("string");
  if ((left instanceof BuiltinType && left.name === "any") || (right instanceof BuiltinType && right.name === "any")) {
    return builtinType("any");
  }
  if (operator === "\\") {
    return checker.isNumberOperatorType(left) && checker.isNumberOperatorType(right) ? builtinType("int") : UNKNOWN_TYPE;
  }
  if (isIntEnumLikeType(checker, left) && isIntEnumLikeType(checker, right)) return builtinType("int");
  if (checker.isNumberOperatorType(left) && checker.isNumberOperatorType(right)) {
    return builtinType(bitwise.has(operator) ? "int" : "number");
  }
  if (isNumberLikeType(left) || isNumberLikeType(right)) return builtinType("number");
  if (isBigIntType(left) && isBigIntType(right)) return builtinType("bigint");
  if (isLongType(left) && isLongType(right)) return builtinType("long");
  return UNKNOWN_TYPE;
}
