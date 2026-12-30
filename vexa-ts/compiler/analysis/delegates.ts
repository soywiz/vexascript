import { callableValueSignature } from "./functionValues";
import { Expr, ObjectLiteral, ObjectProperty } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import { Scope } from "./model";
import {
  type AnalysisType, BuiltinType, FunctionType, NamedType, ObjectType, TupleType, UnionType, UNKNOWN_TYPE,
  isUnknownType, typeToString
} from "./types";
import type { TypeChecker } from "./TypeChecker";

export function validateVariableDelegateType(checker: TypeChecker, delegateType: AnalysisType, node: Node): void {
  if (isUnknownType(delegateType) || (delegateType instanceof BuiltinType && delegateType.name === "any")) {
    return;
  }
  if (delegateType instanceof TupleType) {
    validateTupleDelegateShape(checker, delegateType.elements, node);
    return;
  }
  if (delegateType instanceof NamedType) {
    if (checker.memberTypeFromObjectType(delegateType, "value") === null) {
      checker.issues.push({
        message: `Type '${delegateType.name}' is not a valid property delegate; it must have a 'value' getter or property`,
        node
      });
      return;
    }
    if (checker.isSetterOnlyMember(delegateType.name, "value")) {
      checker.issues.push({
        message: `Type '${delegateType.name}' is not a valid property delegate; property 'value' has no getter`,
        node
      });
      return;
    }
    return;
  }
  if (isValidVariableDelegateType(checker, delegateType)) {
    return;
  }
  checker.issues.push({
    message: `Type '${typeToString(delegateType)}' is not a valid property delegate; expected a function, tuple, or object with a 'value' property`,
    node
  });
}

function validateTupleDelegateShape(checker: TypeChecker, elements: AnalysisType[], node: Node): void {
  if (elements.length === 0) {
    checker.issues.push({
      message: "Property delegate tuple must not be empty",
      node
    });
    return;
  }
  if (elements.length > 2) {
    checker.issues.push({
      message: `Property delegate tuple must have 1 or 2 elements, got ${elements.length}`,
      node
    });
    return;
  }
  if (elements.length === 1) {
    return;
  }
  // elements.length === 2: [getter, setter]
  const setter = elements[1]!;
  const setterFunction = callableValueSignature(checker, setter);
  if (!setterFunction) {
    checker.issues.push({
      message: `Second element of property delegate tuple must be a setter function, got '${typeToString(setter)}'`,
      node
    });
    return;
  }
  if (setterFunction.parameters.length === 0) {
    checker.issues.push({
      message: "Setter function of property delegate tuple must have at least one parameter",
      node
    });
    return;
  }
  const getterOrValue = elements[0]!;
  const getterValueType = getterOrValue instanceof FunctionType ? getterOrValue.returnType : getterOrValue;
  const setterParamType = setterFunction.parameters[0]!.type;
  if (
    !isUnknownType(getterValueType) &&
    !isUnknownType(setterParamType) &&
    !checker.isTypeAssignable(getterValueType, setterParamType)
  ) {
    checker.issues.push({
      message: `Getter type '${typeToString(getterValueType)}' is not assignable to setter parameter type '${typeToString(setterParamType)}'`,
      node
    });
  }
}

function isValidVariableDelegateType(checker: TypeChecker, delegateType: AnalysisType): boolean {
  if (isUnknownType(delegateType) || (delegateType instanceof BuiltinType && delegateType.name === "any")) {
    return true;
  }
  if (delegateType instanceof FunctionType) {
    return true;
  }
  if (delegateType instanceof ObjectType) {
    return (delegateType as ObjectType).properties.has("value");
  }
  if (delegateType instanceof NamedType) {
    return checker.memberTypeFromObjectType(delegateType, "value") !== null &&
      !checker.isSetterOnlyMember(delegateType.name, "value");
  }
  if (delegateType instanceof UnionType) {
    const union = delegateType as UnionType;
    return union.types.every((member) => isValidVariableDelegateType(checker, member));
  }
  return false;
}

export function delegateValueType(checker: TypeChecker, delegateType: AnalysisType): AnalysisType {
  if (delegateType instanceof FunctionType) {
    return delegateType.returnType;
  }
  if (delegateType instanceof TupleType) {
    const getterOrValueType = delegateType.elements[0] ?? UNKNOWN_TYPE;
    return getterOrValueType instanceof FunctionType ? getterOrValueType.returnType : getterOrValueType;
  }
  if (delegateType instanceof ObjectType) {
    return (delegateType as ObjectType).properties.get("value") ?? UNKNOWN_TYPE;
  }
  if (delegateType instanceof NamedType) {
    return checker.memberTypeFromObjectType(delegateType, "value") ?? UNKNOWN_TYPE;
  }
  return UNKNOWN_TYPE;
}

export function classDelegateExpressionType(checker: TypeChecker, expression: Expr, scope: Scope, expectedType: AnalysisType | undefined): AnalysisType {
  if (expression instanceof ObjectLiteral) {
    const objectLiteral = expression as ObjectLiteral;
    if (objectLiteral.properties.length === 1) {
      const property = objectLiteral.properties[0]!;
      if (property instanceof ObjectProperty && (property as ObjectProperty).shorthand === true) {
        return checker.visitExpression((property as ObjectProperty).value, scope, expectedType);
      }
    }
  }

  const expressionType = checker.visitExpression(expression, scope, expectedType);
  if (expressionType instanceof FunctionType && expressionType.parameters.length === 0) {
    return expressionType.returnType;
  }
  return expressionType;
}
