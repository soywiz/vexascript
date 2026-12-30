import { AsExpression, CallExpression, Expr, NodeKind, NonNullExpression, SatisfiesExpression } from "compiler/syntax/ast";
import {
  type AnalysisType, ArrayType, FunctionType, NamedType, ObjectType, RangeType, TupleType, UnionType,
  IntersectionType, isUnknownType
} from "./types";
import { isDynamicPropertyName } from "./propertyNames";
import { typeContainsUnknown, typeContainsLiteral } from "./typeClassifiers";
import { escapeRegexText } from "./typeNames";

export function typeContainsTypeParameterReference(
  type: AnalysisType,
  typeParameters: ReadonlySet<string>
): boolean {
  if (type instanceof NamedType) {
    for (const typeParameter of typeParameters) {
      if (
        type.name === typeParameter
        || type.name.includes(typeParameter) && new RegExp(`(?:^|[^A-Za-z0-9_$])${escapeRegexText(typeParameter)}(?![A-Za-z0-9_$])`).test(type.name)
      ) {
        return true;
      }
    }
    for (const argument of type.typeArguments ?? []) {
      if (typeContainsTypeParameterReference(argument, typeParameters)) return true;
    }
    return false;
  }
  if (type instanceof ArrayType || type instanceof RangeType) {
    return typeContainsTypeParameterReference(type.elementType, typeParameters);
  }
  if (type instanceof TupleType) {
    for (const element of type.elements) {
      if (typeContainsTypeParameterReference(element, typeParameters)) return true;
    }
    return false;
  }
  if (type instanceof UnionType || type instanceof IntersectionType) {
    for (const member of type.types) {
      if (typeContainsTypeParameterReference(member, typeParameters)) return true;
    }
    return false;
  }
  if (type instanceof FunctionType) {
    const functionType = type as FunctionType;
    for (const parameter of functionType.parameters) {
      if (typeContainsTypeParameterReference(parameter.type, typeParameters)) return true;
    }
    return typeContainsTypeParameterReference(functionType.returnType, typeParameters);
  }
  if (type instanceof ObjectType) {
    for (const property of (type as ObjectType).properties.values()) {
      if (typeContainsTypeParameterReference(property, typeParameters)) return true;
    }
    return false;
  }
  return false;
}

export function canReliablyValidateTypeArgumentConstraint(type: AnalysisType): boolean {
  if (isUnknownType(type) || typeContainsUnknown(type)) {
    return false;
  }
  if (type instanceof UnionType || type instanceof IntersectionType) {
    return type.types.every((member) => canReliablyValidateTypeArgumentConstraint(member));
  }
  if (type instanceof TupleType) {
    return type.elements.every((member) => canReliablyValidateTypeArgumentConstraint(member));
  }
  if (type instanceof ArrayType) {
    return canReliablyValidateTypeArgumentConstraint(type.elementType);
  }
  if (type instanceof ObjectType) {
    for (const [propertyName, propertyType] of type.properties) {
      if (isDynamicPropertyName(propertyName) && typeContainsLiteral(propertyType)) {
        return false;
      }
    }
    return true;
  }
  if (type instanceof NamedType && (type.name.includes(".") || type.name.includes("["))) {
    // Qualified and computed constraints are deferred until namespace aliases,
    // indexed access, and inherited generic members have been materialized.
    return false;
  }
  return true;
}

export function constraintSourceCallExpression(expression: Expr): CallExpression | null {
  switch (expression.kind) {
    case NodeKind.CallExpression:
      return expression as CallExpression;
    case NodeKind.NonNullExpression:
      return constraintSourceCallExpression((expression as NonNullExpression).expression);
    case NodeKind.AsExpression:
      return constraintSourceCallExpression((expression as AsExpression).expression);
    case NodeKind.SatisfiesExpression:
      return constraintSourceCallExpression((expression as SatisfiesExpression).expression);
    default:
      return null;
  }
}

export function constraintForNamedTypeParameter(
  calleeType: AnalysisType | undefined,
  typeParameterName: string
): AnalysisType | null {
  if (!calleeType) {
    return null;
  }
  if (calleeType instanceof FunctionType) {
    return calleeType.typeParameterConstraints?.get(typeParameterName) ?? null;
  }
  if (calleeType instanceof UnionType) {
    for (const member of calleeType.types) {
      if (!(member instanceof FunctionType)) {
        continue;
      }
      const constraint = member.typeParameterConstraints?.get(typeParameterName);
      if (constraint) {
        return constraint;
      }
    }
  }
  return null;
}
