import {
  AsExpression, AssignmentExpression, BlockStatement, CharacterLiteral, Expr, ExprStatement, FloatLiteral,
  Identifier, IntLiteral, MemberExpression, NodeKind, NonNullExpression, SatisfiesExpression,
  type Statement, StringLiteral, TryStatement, UnaryExpression, nodeStartOffset
} from "compiler/syntax/ast";
import { Scope } from "./model";
import {
  type AnalysisType, BuiltinType, type BuiltinTypeName, UnionType, UNKNOWN_TYPE, builtinType, isUnknownType, unionType
} from "./types";
import { isBuiltinTypeNamed, isNullishType } from "./typeClassifiers";
import { hasNullishUnionMember, removeNullishFromType } from "./typeOperations";
import { statementPreventsSwitchFallthrough } from "./controlFlow";
import type { TypeChecker } from "./TypeChecker";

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

export function narrowedType(scope: Scope, expression: Expr | string): AnalysisType | null {
  const stableKey = typeof expression === "string" ? expression : stableFlowReference(expression);
  if (!stableKey) {
    return null;
  }
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const narrowed = current.narrowedExpressionTypes?.get(stableKey);
    if (narrowed !== undefined) {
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

export function setNarrowedType(scope: Scope, key: string, type: AnalysisType | null): void {
  const narrowed = scope.narrowedExpressionTypes ?? new Map<string, AnalysisType | null>();
  narrowed.set(key, type);
  scope.narrowedExpressionTypes = narrowed;
}

// A null entry masks an inherited fact without changing a sibling branch.
function invalidateMemberNarrowings(scope: Scope, key: string): void {
  const prefix = key + ".";
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (!current.narrowedExpressionTypes) continue;
    for (const name of current.narrowedExpressionTypes.keys()) {
      if (name.startsWith(prefix) || (name === key && key.includes("."))) setNarrowedType(scope, name, null);
    }
  }
}

// A catch that leaves this path cannot bypass a write on the way to
// the next statement. Keep the write's scope to reject shadowed names.
export function tryWritesReachContinuation(checker: TypeChecker, statement: TryStatement): boolean {
  return !statement.catchClause || statementPreventsSwitchFallthrough(statement.catchClause.body, checker.callDoesNotReturn);
}

export function narrowAfterGuardInitialization(
  checker: TypeChecker, branch: Statement, scope: Scope, assignmentScope: Scope,
  alternateFor?: (name: string) => AnalysisType | undefined
): void {
  const statements = branch instanceof BlockStatement ? branch.body : [branch];
  narrowAfterInitializations(checker, statements, scope, assignmentScope, alternateFor);
}

export function narrowAfterInitializations(
  checker: TypeChecker, statements: Statement[], scope: Scope, assignmentScope: Scope,
  alternateFor?: (name: string) => AnalysisType | undefined
): void {
  for (const child of statements) {
    if (child instanceof TryStatement && tryWritesReachContinuation(checker, child)) {
      narrowAfterInitializations(checker, child.tryBlock.body, scope, checker.scopeFor(child.tryBlock, assignmentScope), alternateFor);
      continue;
    }
    if (!(child instanceof ExprStatement) || !(child.expression instanceof AssignmentExpression) ||
      child.expression.operator !== "=") continue;
    const key = stableFlowReference(child.expression.left);
    if (!key) continue;
    // An unknown bypass can cancel a previous fact but cannot establish a new one.
    const alternate = alternateFor ? alternateFor(key) ?? narrowedType(scope, key) ?? UNKNOWN_TYPE : undefined;
    narrowAfterInitialization(checker, child.expression, scope, alternate, assignmentScope);
  }
}

export function narrowAfterInitialization(
  checker: TypeChecker,
  assignment: AssignmentExpression,
  scope: Scope,
  alternate?: AnalysisType,
  assignmentScope = scope
): void {
  const left = assignment.left;
  const key = stableFlowReference(left);
  if (!key) return;
  if (scope !== assignmentScope) {
    const root = key.split(".", 1)[0]!;
    const offset = nodeStartOffset(left);
    if (checker.resolve(root, scope, offset)?.node !== checker.resolve(root, assignmentScope, offset)?.node) return;
  }
  invalidateMemberNarrowings(scope, key);
  const assigned = checker.expressionTypes.get(assignment.right);
  if (!assigned) return;
  const knownValue = (type: AnalysisType): boolean =>
    !isUnknownType(type) && !isBuiltinTypeNamed(type, "any") && !checker.typeIncludesNullish(type);
  if (alternate && !knownValue(alternate)) return;
  if (left instanceof MemberExpression) {
    // Keep the declared field shape and its origin, even for an object literal.
    const declared = checker.expressionTypes.get(left);
    if (declared && hasNullishUnionMember(declared) && knownValue(assigned) && checker.isTypeAssignable(assigned, declared)) {
      setNarrowedType(scope, key, removeNullishFromType(declared));
    }
    return;
  }
  if (!(left instanceof Identifier)) return;
  const symbol = checker.resolve(left.name, scope, nodeStartOffset(left));
  if (!symbol || symbol.kind !== "variable" || symbol.isReadonly || symbol.implicitReceiver) return;
  const declared = checker.declaredIdentifierAssignmentType(left, scope);
  if (!declared || !checker.typeIncludesNullish(declared)) return;
  // A guard may have narrowed the old value to just null or undefined.
  // Replace that fact after a write even when the new value is nullable.
  const replacesNullish = !alternate && assignment.operator === "=" &&
    isNullishType(symbol.type) && hasNullishUnionMember(assigned);
  if ((!replacesNullish && !knownValue(assigned)) ||
    !checker.isTypeAssignable(assigned, declared) || checker.bound.assignmentCounts.get(left.name) !== 1) {
    return;
  }
  const type = !alternate ? assigned : checker.isTypeAssignable(assigned, alternate)
    ? alternate : checker.combineReachableTypes([alternate, assigned]);
  const narrowed = singleNarrowing(left.name, type);
  checker.applyFlowNarrowings(scope, narrowed, narrowed);
}
