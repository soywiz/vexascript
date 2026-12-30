import { Expr, Identifier, isOptionalChain, MemberExpression, VarStatement } from "compiler/syntax/ast";
import { type AnalysisType, ArrayType, NamedType, TupleType, UnionType } from "./types";
import { isIntType, isNullishType } from "./typeClassifiers";

export function isLValueExpression(expression: Expr): boolean {
  return isAssignmentTarget(expression) && !isOptionalChain(expression);
}

export function isAssignmentTarget(expression: Expr): boolean {
  return expression instanceof Identifier || expression instanceof MemberExpression;
}

export function isReadonlyExtension(property: VarStatement): boolean {
  return !property.accessors?.some((accessor) => accessor.accessorKind === "set");
}

export function isReadonlyIndexedAccess(objectType: AnalysisType, propertyType: AnalysisType): boolean {
  if (objectType instanceof UnionType) {
    return objectType.types.some((member) =>
      !isNullishType(member) && isReadonlyIndexedAccess(member, propertyType)
    );
  }
  if (objectType instanceof TupleType && isIntType(propertyType)) {
    return objectType.isReadonly === true;
  }
  if (objectType instanceof ArrayType && isIntType(propertyType)) {
    return objectType.isReadonly === true;
  }
  if (
    objectType instanceof NamedType
    && objectType.name === "ReadonlyArray"
    && isIntType(propertyType)
  ) {
    return true;
  }
  return false;
}
