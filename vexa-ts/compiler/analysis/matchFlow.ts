import { staticObjectPropertyName } from "./objectLiterals";
import {
  ArrayHole, ArrayLiteral, BinaryExpression, BooleanLiteral, CharacterLiteral, Expr, FloatLiteral,
  Identifier, IntLiteral, MatcherBindingPattern, NodeKind, ObjectLiteral, ObjectProperty,
  ObjectSpreadProperty, RegExpLiteral, SpreadExpression, StringLiteral
} from "compiler/syntax/ast";
import { Scope } from "./model";
import {
  type AnalysisType, ArrayType, BuiltinType, type BuiltinTypeName, NamedType, ObjectType, TupleType,
  UnionType, UNKNOWN_TYPE, arrayType, builtinType, intersectionType, isSameType, isUnknownType,
  literalType, namedType, objectTypeWithProperties, tupleType, unionType, LiteralType
} from "./types";
import { primitiveMatcherKind } from "./matcherPatterns";
import type { TypeChecker } from "./TypeChecker";

export function visitMatcherPattern(checker: TypeChecker, pattern: Expr, scope: Scope): void {
  if (pattern instanceof MatcherBindingPattern) return;
  if (pattern instanceof Identifier && primitiveMatcherKind(pattern.name) !== null) return;
  if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
    visitMatcherPattern(checker, pattern.right, scope);
    return;
  }
  if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
    visitMatcherPattern(checker, pattern.left, scope);
    visitMatcherPattern(checker, pattern.right, scope);
    return;
  }
  if (pattern instanceof ObjectLiteral) {
    for (const property of pattern.properties) {
      if (property instanceof ObjectSpreadProperty) {
        checker.issues.push({ message: "Object rest patterns are not supported yet", node: property });
        continue;
      }
      const objectProperty = property as ObjectProperty;
      if (objectProperty.computed) {
        checker.visitExpression(objectProperty.key, scope);
        checker.issues.push({ message: "Computed object keys are not supported in matcher patterns yet", node: objectProperty.key });
      }
      if (!objectProperty.shorthand) {
        visitMatcherPattern(checker, objectProperty.value, scope);
      }
    }
    return;
  }
  if (pattern instanceof ArrayLiteral) {
    for (const element of pattern.elements) {
      if (element instanceof ArrayHole) continue;
      if (element instanceof SpreadExpression) {
        if (element.matcherWildcard === true) continue;
        checker.issues.push({
          message: "Array rest bindings are not supported; use a standalone '...' wildcard",
          node: element
        });
        continue;
      }
      visitMatcherPattern(checker, element, scope);
    }
    return;
  }
  if (pattern instanceof RegExpLiteral) {
    if (pattern.flags !== "" && pattern.flags !== "g" && pattern.flags !== "i" &&
      pattern.flags !== "gi" && pattern.flags !== "ig") {
      checker.issues.push({
        message: "Regular-expression matcher patterns only support the portable 'g' and 'i' flags",
        node: pattern
      });
    }
  }
  checker.visitExpression(pattern, scope);
}

function matcherPatternType(checker: TypeChecker, pattern: Expr): AnalysisType {
  if (pattern instanceof MatcherBindingPattern) {
    return checker.typeFromAnnotationLoose(pattern.typeAnnotation) ?? UNKNOWN_TYPE;
  }
  if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
    const comparedType = matcherPatternType(checker, pattern.right);
    if (comparedType instanceof LiteralType) {
      return builtinType(comparedType.base === "number" ? "number" : comparedType.base);
    }
    return comparedType;
  }
  if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
    const types = [matcherPatternType(checker, pattern.left), matcherPatternType(checker, pattern.right)];
    return pattern.operator === "&&" ? intersectionType(types) : unionType(types);
  }
  switch (pattern.kind) {
    case NodeKind.IntLiteral:
    case NodeKind.CharacterLiteral:
      return literalType("number", (pattern as IntLiteral | CharacterLiteral).value);
    case NodeKind.FloatLiteral:
      return literalType("number", (pattern as FloatLiteral).value);
    case NodeKind.StringLiteral:
      return literalType("string", (pattern as StringLiteral).value);
    case NodeKind.RegExpLiteral:
      return builtinType("string");
    case NodeKind.BooleanLiteral:
      return literalType("boolean", (pattern as BooleanLiteral).value);
    case NodeKind.BigIntLiteral:
      return builtinType("bigint");
    case NodeKind.LongLiteral:
      return builtinType("long");
    case NodeKind.NullLiteral:
      return builtinType("null");
    case NodeKind.UndefinedLiteral:
      return builtinType("undefined");
    case NodeKind.Identifier:
      return primitiveMatcherKind((pattern as Identifier).name) !== null
        ? builtinType((pattern as Identifier).name as BuiltinTypeName)
        : namedType((pattern as Identifier).name);
    case NodeKind.ObjectLiteral: {
      const properties = new Map<string, AnalysisType>();
      for (const property of (pattern as ObjectLiteral).properties) {
        if (!(property instanceof ObjectProperty)) continue;
        const name = staticObjectPropertyName(checker, property);
        if (!name) continue;
        properties.set(name, property.shorthand ? UNKNOWN_TYPE : matcherPatternType(checker, property.value));
      }
      return objectTypeWithProperties(properties);
    }
    case NodeKind.ArrayLiteral: {
      const arrayPattern = pattern as ArrayLiteral;
      if (arrayPattern.elements.some((element) =>
        element instanceof SpreadExpression && element.matcherWildcard === true
      )) {
        return arrayType(UNKNOWN_TYPE);
      }
      return tupleType(arrayPattern.elements.map((element) =>
        element instanceof ArrayHole || element instanceof SpreadExpression
          ? UNKNOWN_TYPE
          : matcherPatternType(checker, element)
      ));
    }
    default:
      return UNKNOWN_TYPE;
  }
}

function matcherPatternPossibility(
  checker: TypeChecker,
  type: AnalysisType,
  pattern: Expr
): "always" | "maybe" | "never" {
  if (pattern instanceof MatcherBindingPattern) {
    if (!pattern.typeAnnotation) return "always";
    const matcherType = matcherPatternType(checker, pattern);
    if (checker.isTypeAssignable(type, matcherType)) return "always";
    return checker.isTypeAssignable(matcherType, type) ? "maybe" : "never";
  }
  if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
    const comparedType = matcherPatternType(checker, pattern.right);
    if (type instanceof LiteralType && comparedType instanceof LiteralType && type.base === comparedType.base) {
      const left = type.value;
      const right = comparedType.value;
      const order = left === right ? 0
        : typeof left === "string" && typeof right === "string" ? (left < right ? -1 : 1)
          : Number(left) - Number(right);
      const matches = pattern.operator === "<" ? order < 0
        : pattern.operator === ">" ? order > 0
          : pattern.operator === "<=" ? order <= 0
            : order >= 0;
      return matches ? "always" : "never";
    }
    const patternType = matcherPatternType(checker, pattern);
    if (checker.isTypeAssignable(type, patternType) || checker.isTypeAssignable(patternType, type)) return "maybe";
    return "never";
  }
  if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
    const left = matcherPatternPossibility(checker, type, pattern.left);
    const right = matcherPatternPossibility(checker, type, pattern.right);
    if (pattern.operator === "&&") {
      if (left === "never" || right === "never") return "never";
      return left === "always" && right === "always" ? "always" : "maybe";
    }
    if (left === "always" || right === "always") return "always";
    return left === "never" && right === "never" ? "never" : "maybe";
  }
  if (type instanceof UnionType) {
    const possibilities = type.types.map((member) => matcherPatternPossibility(checker, member, pattern));
    if (possibilities.every((possibility) => possibility === "always")) return "always";
    if (possibilities.every((possibility) => possibility === "never")) return "never";
    return "maybe";
  }
  if (isUnknownType(type) || (type instanceof BuiltinType && (type.name === "any" || type.name === "unknown"))) {
    return "maybe";
  }
  if (pattern instanceof RegExpLiteral) {
    if (type instanceof LiteralType) {
      if (type.base !== "string") return "never";
      try {
        return new RegExp(pattern.pattern, pattern.flags).test(String(type.value)) ? "always" : "never";
      } catch {
        return "maybe";
      }
    }
    const stringType = builtinType("string");
    return checker.isTypeAssignable(type, stringType) || checker.isTypeAssignable(stringType, type)
      ? "maybe"
      : "never";
  }
  if (pattern instanceof ObjectLiteral) {
    if (!(type instanceof ObjectType)) {
      return type instanceof NamedType || (type instanceof BuiltinType && type.name === "object") ? "maybe" : "never";
    }
    let result: "always" | "maybe" = "always";
    for (const property of pattern.properties) {
      if (!(property instanceof ObjectProperty)) return "maybe";
      const name = staticObjectPropertyName(checker, property);
      if (!name) return "maybe";
      const propertyType = type.properties.get(name);
      if (!propertyType) return "never";
      if (property.shorthand) continue;
      const possibility = matcherPatternPossibility(checker, propertyType, property.value);
      if (possibility === "never") return "never";
      if (possibility === "maybe") result = "maybe";
    }
    return result;
  }
  if (pattern instanceof ArrayLiteral) {
    const wildcardIndex = pattern.elements.findIndex((element) =>
      element instanceof SpreadExpression && element.matcherWildcard === true
    );
    const minimumLength = pattern.elements.length - (wildcardIndex >= 0 ? 1 : 0);
    if (type instanceof TupleType) {
      if (wildcardIndex >= 0
        ? type.elements.length < minimumLength
        : type.elements.length !== pattern.elements.length) return "never";
      let result: "always" | "maybe" = "always";
      for (let index = 0; index < pattern.elements.length; index += 1) {
        const element = pattern.elements[index]!;
        if (element instanceof ArrayHole) continue;
        if (element instanceof SpreadExpression) {
          if (element.matcherWildcard === true) continue;
          return "maybe";
        }
        const tupleIndex = wildcardIndex >= 0 && index > wildcardIndex
          ? type.elements.length - (pattern.elements.length - index)
          : index;
        const possibility = matcherPatternPossibility(checker, type.elements[tupleIndex]!, element);
        if (possibility === "never") return "never";
        if (possibility === "maybe") result = "maybe";
      }
      return result;
    }
    if (type instanceof ArrayType) {
      for (const element of pattern.elements) {
        if (element instanceof ArrayHole || element instanceof SpreadExpression) continue;
        if (matcherPatternPossibility(checker, type.elementType, element) === "never") return "never";
      }
      return "maybe";
    }
    return "never";
  }
  const matcherType = matcherPatternType(checker, pattern);
  if (type instanceof LiteralType && matcherType instanceof LiteralType) {
    return isSameType(type, matcherType) ? "always" : "never";
  }
  if (pattern instanceof Identifier) {
    if (checker.isTypeAssignable(type, matcherType)) return "always";
    return checker.isTypeAssignable(matcherType, type) ? "maybe" : "never";
  }
  return checker.isTypeAssignable(matcherType, type) ? "maybe" : "never";
}

export function narrowMatchPattern(checker: TypeChecker, originalType: AnalysisType, pattern: Expr, truthy: boolean): AnalysisType {
  if (originalType instanceof UnionType) {
    const remaining = originalType.types.filter((member) => {
      const possibility = matcherPatternPossibility(checker, member, pattern);
      return truthy ? possibility !== "never" : possibility !== "always";
    });
    if (remaining.length === 0) return builtinType("never");
    return remaining.length === 1 ? remaining[0]! : unionType(remaining);
  }
  const possibility = matcherPatternPossibility(checker, originalType, pattern);
  if ((truthy && possibility === "never") || (!truthy && possibility === "always")) {
    return builtinType("never");
  }
  if (
    truthy &&
    (isUnknownType(originalType) || (originalType instanceof BuiltinType && (originalType.name === "any" || originalType.name === "unknown")))
  ) {
    return matcherPatternType(checker, pattern);
  }
  return originalType;
}
