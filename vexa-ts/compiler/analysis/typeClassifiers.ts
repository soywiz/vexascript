import { ArrowFunctionExpression, Expr, FunctionExpression } from "compiler/syntax/ast";
import {
  type AnalysisType, ArrayType, BuiltinType, FunctionType, IntersectionType, LiteralType, NamedType,
  ObjectType, RangeType, TupleType, UnionType, isUnknownType
} from "./types";

export function isIntType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return (
    (type instanceof BuiltinType && type.name === "int") ||
    (type instanceof LiteralType && type.base === "number" && Number.isInteger(type.value))
  );
}

export function isStringLikeType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return (
    (type instanceof BuiltinType && type.name === "string") ||
    (type instanceof LiteralType && type.base === "string")
  );
}

export function isBigIntType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return type instanceof BuiltinType && type.name === "bigint";
}

export function isLongType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return type instanceof BuiltinType && type.name === "long";
}

export function isNumberType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return (
    (type instanceof BuiltinType && (type.name === "int" || type.name === "number")) ||
    (type instanceof LiteralType && type.base === "number")
  );
}

export function isNumericType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return type instanceof BuiltinType && type.name === "numeric";
}

/**
 * Whether a type belongs to the numeric tower rooted at `numeric`:
 * `numeric` itself, the integer family (`int`/`number` and numeric literals)
 * and the big-integer family (`long`/`bigint`).
 */
export function isNumericFamilyType(type: AnalysisType | null | undefined): boolean {
  return isNumericType(type) || isNumberType(type) || isLongType(type) || isBigIntType(type);
}

export function isNullishType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  return type instanceof BuiltinType && (type.name === "null" || type.name === "undefined");
}

export function keepsNonNullish(type: AnalysisType): boolean {
  return !isNullishType(type) && !isBuiltinTypeNamed(type, "void");
}

export function isEmptyObjectType(type: AnalysisType): boolean {
  return type instanceof ObjectType && type.properties.size === 0;
}

export function isPrimitiveLikeOperatorType(type: AnalysisType | null | undefined): boolean {
  if (!type) return false;
  if (type instanceof BuiltinType) {
    return (
      type.name === "int" ||
      type.name === "number" ||
      type.name === "string" ||
      type.name === "boolean" ||
      type.name === "bigint" ||
      type.name === "long" ||
      type.name === "any" ||
      type.name === "void" ||
      type.name === "null" ||
      type.name === "undefined"
    );
  }
  if (type instanceof LiteralType) {
    return true;
  }
  return false;
}

export function typeContainsNever(type: AnalysisType): boolean {
  if (type instanceof BuiltinType) {
    return type.name === "never";
  }
  if (type instanceof UnionType || type instanceof IntersectionType) {
    return type.types.some((member) => typeContainsNever(member));
  }
  if (type instanceof ObjectType) {
    return [...type.properties.values()].some((propertyType) => typeContainsNever(propertyType));
  }
  return false;
}

export function typeContainsUnknown(type: AnalysisType): boolean {
  if (isUnknownType(type)) {
    return true;
  }
  if (type instanceof BuiltinType && (type.name === "unknown" || type.name === "any")) {
    return true;
  }
  if (type instanceof NamedType) {
    return (type.typeArguments ?? []).some((argument) => typeContainsUnknown(argument));
  }
  if (type instanceof ArrayType || type instanceof RangeType) {
    return typeContainsUnknown(type.elementType);
  }
  if (type instanceof TupleType) {
    return type.elements.some((element) => typeContainsUnknown(element));
  }
  if (type instanceof UnionType || type instanceof IntersectionType) {
    return type.types.some((member) => typeContainsUnknown(member));
  }
  if (type instanceof FunctionType) {
    return type.parameters.some((parameter) => typeContainsUnknown(parameter.type)) ||
      typeContainsUnknown(type.returnType);
  }
  if (type instanceof ObjectType) {
    return [...type.properties.values()].some((property) => typeContainsUnknown(property));
  }
  return false;
}

export function typeContainsLiteral(type: AnalysisType): boolean {
  if (type instanceof LiteralType) return true;
  if (type instanceof UnionType || type instanceof IntersectionType) {
    return type.types.some((member) => typeContainsLiteral(member));
  }
  if (type instanceof ArrayType) return typeContainsLiteral(type.elementType);
  if (type instanceof TupleType) return type.elements.some((member) => typeContainsLiteral(member));
  if (type instanceof NamedType) return (type.typeArguments ?? []).some((member) => typeContainsLiteral(member));
  if (type instanceof ObjectType) return [...type.properties.values()].some((member) => typeContainsLiteral(member));
  return false;
}

export function isBuiltinTypeNamed(
  type: AnalysisType | null | undefined,
  name: BuiltinType["name"]
): boolean {
  return Boolean(type && type instanceof BuiltinType && type.name === name);
}

export function isFunctionLikeExpression(
  expression: Expr
): expression is ArrowFunctionExpression | FunctionExpression {
  return expression instanceof ArrowFunctionExpression || expression instanceof FunctionExpression;
}
