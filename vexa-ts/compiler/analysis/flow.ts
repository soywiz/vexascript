import { AsExpression, CharacterLiteral, Expr, FloatLiteral, Identifier, IntLiteral, MemberExpression, NodeKind, NonNullExpression, SatisfiesExpression, StringLiteral, UnaryExpression } from "compiler/syntax/ast";
import { Scope } from "./model";
import {
  type AnalysisType, BuiltinType, type BuiltinTypeName, UnionType, builtinType, isUnknownType, unionType
} from "./types";
import { isBuiltinTypeNamed } from "./typeClassifiers";

export function singleNarrowing(name: string, type: AnalysisType): Map<string, AnalysisType> {
  const result = new Map<string, AnalysisType>();
  result.set(name, type);
  return result;
}

export function unionSharedNarrowings(
  left: Map<string, AnalysisType>,
  right: Map<string, AnalysisType>
): Map<string, AnalysisType> {
  const result = new Map<string, AnalysisType>();
  for (const [key, leftType] of left) {
    const rightType = right.get(key);
    if (rightType) {
      result.set(key, unionType([leftType, rightType]));
    }
  }
  return result;
}

export function primitiveTypeofCheck(expression: Expr, value: Expr): { expression: Expr; name: BuiltinTypeName } | null {
  if (!(expression instanceof UnaryExpression) || expression.operator !== "typeof" || !(value instanceof StringLiteral)) {
    return null;
  }
  switch (value.value) {
    case "string":
    case "number":
    case "bigint":
    case "boolean":
    case "symbol":
    case "undefined":
    case "object":
      return { expression: expression.argument, name: value.value };
    default:
      return null;
  }
}

export function stableFlowReference(expression: Expr, allowOptional = false): string | null {
  switch (expression.kind) {
    case NodeKind.Identifier:
      return (expression as Identifier).name;
    case NodeKind.MemberExpression: {
      const member = expression as MemberExpression;
      if (!allowOptional && member.optional === true || member.computed) {
        return null;
      }
      const objectKey = stableFlowReference(member.object, allowOptional);
      if (!objectKey) {
        return null;
      }
      if (member.property instanceof Identifier) {
        return `${objectKey}.${(member.property as Identifier).name}`;
      }
      if (member.property instanceof StringLiteral) {
        return `${objectKey}.${(member.property as StringLiteral).value}`;
      }
      if (member.property instanceof IntLiteral || member.property instanceof CharacterLiteral || member.property instanceof FloatLiteral) {
        return `${objectKey}.${String(member.property.value)}`;
      }
      return null;
    }
    case NodeKind.NonNullExpression:
      return stableFlowReference((expression as NonNullExpression).expression, allowOptional);
    case NodeKind.AsExpression:
      return stableFlowReference((expression as AsExpression).expression, allowOptional);
    case NodeKind.SatisfiesExpression:
      return stableFlowReference((expression as SatisfiesExpression).expression, allowOptional);
    default:
      return null;
  }
}

export function narrowedType(scope: Scope, expression: Expr): AnalysisType | null {
  const stableKey = stableFlowReference(expression);
  if (!stableKey) {
    return null;
  }
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const narrowed = current.narrowedExpressionTypes?.get(stableKey);
    if (narrowed) {
      return narrowed;
    }
  }
  return null;
}

export function resolveOptionalAccessType(type: AnalysisType, optional: boolean): AnalysisType {
  if (!optional || isUnknownType(type) || (type instanceof BuiltinType && type.name === "any")) {
    return type;
  }
  if (type instanceof UnionType && type.types.some((member) =>
    isBuiltinTypeNamed(member, "undefined")
  )) {
    return type;
  }
  return unionType([type, builtinType("undefined")]);
}
