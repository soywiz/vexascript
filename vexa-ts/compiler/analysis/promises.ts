import { Expr, UnaryExpression } from "compiler/syntax/ast";
import { type AnalysisType, NamedType, UnionType } from "./types";
import { combineTypes, unwrapPromiseType } from "./typeOperations";

export function isGoExpression(expression: Expr): boolean {
  return expression instanceof UnaryExpression && (expression as UnaryExpression).operator === "go";
}

export function isPromiseMethodName(name: string): boolean {
  return name === "then" || name === "catch" || name === "finally";
}

export function getAsyncReturnValueType(returnType: AnalysisType): AnalysisType | null {
  if (returnType instanceof UnionType) {
    const asyncMemberTypes: AnalysisType[] = [];
    let sawPromiseLikeMember = false;
    for (const member of returnType.types) {
      const unwrapped = unwrapPromiseType(member);
      if (unwrapped !== null) {
        asyncMemberTypes.push(unwrapped);
        sawPromiseLikeMember = true;
        continue;
      }
      asyncMemberTypes.push(member);
    }
    return sawPromiseLikeMember
      ? combineTypes(asyncMemberTypes)
      : null;
  }
  return unwrapPromiseType(returnType);
}

export function promiseLikeIterableValueTypeParameter(
  elementType: AnalysisType,
  typeParameters: Set<string>
): string | null {
  if (!(elementType instanceof UnionType)) {
    return null;
  }
  for (const member of elementType.types) {
    if (!(member instanceof NamedType) || member.name !== "PromiseLike") {
      continue;
    }
    const valueType = member.typeArguments?.[0];
    if (valueType instanceof NamedType && typeParameters.has(valueType.name)) {
      return valueType.name;
    }
  }
  return null;
}
