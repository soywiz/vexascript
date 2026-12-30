import { emitExpression, type Emitter } from "./emitter";
import { primitiveMatcherKind } from "compiler/analysis/matcherPatterns";
import {
  ArrayHole, ArrayLiteral, BinaryExpression, Expr, FloatLiteral, Identifier, IntLiteral, MatcherBindingPattern,
  NodeKind, ObjectLiteral, ObjectProperty, RegExpLiteral, SpreadExpression, StringLiteral
} from "compiler/syntax/ast";

export function isStructuralMatcherPattern(expression: Expr): boolean {
  return (expression instanceof BinaryExpression && (expression.matcherCombinator === true || expression.matcherRelational === true)) ||
    expression instanceof ObjectLiteral ||
    expression instanceof ArrayLiteral ||
    expression instanceof RegExpLiteral ||
    expression instanceof MatcherBindingPattern ||
    (expression instanceof Identifier && primitiveMatcherKind(expression.name) !== null) ||
    expression.kind === NodeKind.IntLiteral ||
    expression.kind === NodeKind.CharacterLiteral ||
    expression.kind === NodeKind.FloatLiteral ||
    expression.kind === NodeKind.BigIntLiteral ||
    expression.kind === NodeKind.LongLiteral ||
    expression.kind === NodeKind.StringLiteral ||
    expression.kind === NodeKind.BooleanLiteral ||
    expression.kind === NodeKind.NullLiteral ||
    expression.kind === NodeKind.UndefinedLiteral;
}

function emitPrimitivePatternTest(typeName: string, subject: string): string | null {
  const kind = primitiveMatcherKind(typeName);
  return kind === null ? null : `typeof ${subject} === ${JSON.stringify(kind)}`;
}

function emittedPatternPropertyKey(property: ObjectProperty): string | null {
  if (property.computed) return null;
  if (property.key instanceof Identifier) return JSON.stringify(property.key.name);
  if (property.key instanceof StringLiteral) return JSON.stringify(property.key.value);
  if (property.key instanceof IntLiteral || property.key instanceof FloatLiteral) {
    return JSON.stringify(String(property.key.value));
  }
  return null;
}

function patternTest(e: Emitter, pattern: Expr, subject: string): string {
  if (pattern instanceof MatcherBindingPattern) {
    return pattern.typeAnnotation
      ? emitPrimitivePatternTest(pattern.typeAnnotation.name, subject) ?? `${subject} instanceof ${emitExpression(e, pattern.typeAnnotation)}`
      : "true";
  }
  if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
    return `${subject} ${pattern.operator} ${emitExpression(e, pattern.right)}`;
  }
  if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
    const operator = pattern.operator === "&&" ? "&&" : "||";
    return `(${patternTest(e, pattern.left, subject)}) ${operator} (${patternTest(e, pattern.right, subject)})`;
  }
  if (pattern instanceof RegExpLiteral) {
    return `typeof ${subject} === "string" && ${emitExpression(e, pattern)}.test(${subject})`;
  }
  if (pattern instanceof Identifier) {
    const primitiveTest = emitPrimitivePatternTest(pattern.name, subject);
    if (primitiveTest) return primitiveTest;
  }
  if (pattern instanceof ObjectLiteral) {
    const checks = [
      `${subject} !== null`,
      `${subject} !== undefined`,
      `(typeof ${subject} === "object" || typeof ${subject} === "function")`
    ];
    for (const property of pattern.properties) {
      if (!(property instanceof ObjectProperty)) return "false";
      const key = emittedPatternPropertyKey(property);
      if (!key) return "false";
      checks.push(`${key} in ${subject}`);
      if (!property.shorthand) {
        checks.push(capturedPatternTest(e, property.value, `${subject}[${key}]`));
      }
    }
    return checks.join(" && ");
  }
  if (pattern instanceof ArrayLiteral) {
    const wildcardIndex = pattern.elements.findIndex((element) =>
      element instanceof SpreadExpression && element.matcherWildcard === true
    );
    const minimumLength = pattern.elements.length - (wildcardIndex >= 0 ? 1 : 0);
    const checks = [
      `Array.isArray(${subject})`,
      wildcardIndex >= 0
        ? `${subject}.length >= ${minimumLength}`
        : `${subject}.length === ${pattern.elements.length}`
    ];
    for (let index = 0; index < pattern.elements.length; index += 1) {
      const element = pattern.elements[index]!;
      if (element instanceof ArrayHole) continue;
      if (element instanceof SpreadExpression) {
        if (element.matcherWildcard === true) continue;
        return "false";
      }
      const subjectIndex = wildcardIndex >= 0 && index > wildcardIndex
        ? `${subject}.length - ${pattern.elements.length - index}`
        : String(index);
      checks.push(capturedPatternTest(e, element, `${subject}[${subjectIndex}]`));
    }
    return checks.join(" && ");
  }
  if (isStructuralMatcherPattern(pattern)) {
    return `Object.is(${subject}, ${emitExpression(e, pattern)})`;
  }
  return `${subject} instanceof ${emitExpression(e, pattern)}`;
}

export function capturedPatternTest(e: Emitter, pattern: Expr, value: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)) return patternTest(e, pattern, value);
  return `(($_pattern) => ${patternTest(e, pattern, "$_pattern")})(${value})`;
}
