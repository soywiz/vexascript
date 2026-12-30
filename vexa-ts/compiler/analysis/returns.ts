import {
  ArrayLiteral, ArrowFunctionExpression, BlockStatement, ClassExpression, DoWhileStatement, Expr,
  ExprStatement, ForStatement, FunctionExpression, IfStatement, LabeledStatement, NodeKind, ReturnStatement,
  SpreadExpression, Statement, SwitchStatement, TryStatement, WhileStatement, WithStatement
} from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import {
  type AnalysisType, NamedType, UNKNOWN_TYPE, builtinType, isUnknownType, namedType, typeToString
} from "./types";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { childNodes } from "compiler/syntax/traversal";
import { statementListAlwaysExits } from "./controlFlow";
import { combineTypes } from "./typeOperations";
import { isGeneratorTypeName } from "./iteration";
import { awaitedUtilityType } from "./typeUtilities";
import { getAsyncReturnValueType } from "./promises";
import type { TypeChecker } from "./TypeChecker";
import { inferYieldTypeFromBlock } from "./generators";

export function reportReturnTypeMismatch(
  checker: TypeChecker,
  sourceType: AnalysisType,
  targetType: AnalysisType,
  node: Node
): void {
  checker.issues.push({
    message: `Type '${typeToString(sourceType)}' is not assignable to return type '${typeToString(targetType)}'`,
    node,
    code: ANALYSIS_ISSUE_CODES.RETURN_TYPE_MISMATCH
  });
}

export function returnValueIsOptional(checker: TypeChecker, returnType: AnalysisType): boolean {
  return checker.isTypeAssignable(builtinType("undefined"), returnType) ||
    checker.isTypeAssignable(builtinType("void"), returnType);
}

export function finalizeFunctionReturnType(
  checker: TypeChecker,
  declaredOrExpectedReturnType: AnalysisType | undefined,
  body: BlockStatement,
  inAsync: boolean,
  inGenerator: boolean = false
): AnalysisType {
  if (inGenerator) {
    const wrapperName = inAsync ? "AsyncGenerator" : "Generator";
    if (declaredOrExpectedReturnType && !isUnknownType(declaredOrExpectedReturnType)) {
      if (
        declaredOrExpectedReturnType instanceof NamedType &&
        isGeneratorTypeName(declaredOrExpectedReturnType.name, inAsync)
      ) {
        return declaredOrExpectedReturnType;
      }
      return namedType(wrapperName, [declaredOrExpectedReturnType]);
    }
    const yieldType = inferYieldTypeFromBlock(checker, body);
    return namedType(wrapperName, [yieldType]);
  }
  if (declaredOrExpectedReturnType && !isUnknownType(declaredOrExpectedReturnType)) {
    if (inAsync && !getAsyncReturnValueType(declaredOrExpectedReturnType)) {
      return namedType("Promise", [declaredOrExpectedReturnType]);
    }
    return declaredOrExpectedReturnType;
  }
  const inferredReturnType = inferReturnTypeFromBlock(checker, body);
  return inAsync ? namedType("Promise", [awaitedUtilityType(inferredReturnType)]) : inferredReturnType;
}

export function inferReturnTypeFromBlock(checker: TypeChecker, body: BlockStatement): AnalysisType {
  const returnExpressionTypes = collectReturnExpressionTypes(checker, body.body);
  if (returnExpressionTypes.length === 0) {
    return builtinType("void");
  }
  return combineTypes(returnExpressionTypes);
}

function collectReturnExpressionTypes(checker: TypeChecker, statements: Statement[]): AnalysisType[] {
  const collected: AnalysisType[] = [];
  for (const statement of statements) {
    collectReturnExpressionTypesFromStatement(checker, statement, collected);
  }
  return collected;
}

function returnExpressionType(checker: TypeChecker, expression: Expr): AnalysisType {
  if (expression instanceof ArrayLiteral && !expression.elements.some((element) => element instanceof SpreadExpression)) {
    return checker.tupleTypeFromArrayLiteral(expression);
  }
  return checker.expressionTypes.get(expression) ?? UNKNOWN_TYPE;
}

function collectReturnExpressionTypesFromStatement(checker: TypeChecker, statement: Statement, collected: AnalysisType[]): void {
  switch (statement.kind) {
    case NodeKind.ExprStatement:
      collectReturnExpressionTypesFromExpression(checker, (statement as ExprStatement).expression, collected);
      return;
    case NodeKind.ReturnStatement: {
      const expression = (statement as ReturnStatement).expression;
      if (expression) {
        collected.push(returnExpressionType(checker, expression));
        collectReturnExpressionTypesFromExpression(checker, expression, collected);
      } else {
        collected.push(builtinType("undefined"));
      }
      return;
    }
    case NodeKind.BlockStatement:
      for (const child of (statement as BlockStatement).body) {
        collectReturnExpressionTypesFromStatement(checker, child, collected);
      }
      return;
    case NodeKind.IfStatement: {
      const ifStatement = statement as IfStatement;
      collectReturnExpressionTypesFromStatement(checker, ifStatement.thenBranch, collected);
      if (ifStatement.elseBranch) {
        collectReturnExpressionTypesFromStatement(checker, ifStatement.elseBranch, collected);
      }
      return;
    }
    case NodeKind.ForStatement:
    case NodeKind.WhileStatement:
    case NodeKind.DoWhileStatement:
    case NodeKind.WithStatement:
    case NodeKind.LabeledStatement:
      collectReturnExpressionTypesFromStatement(checker,
        (statement as ForStatement | WhileStatement | DoWhileStatement | WithStatement | LabeledStatement).body,
        collected
      );
      return;
    case NodeKind.SwitchStatement:
      for (const switchCase of (statement as SwitchStatement).cases) {
        for (const consequent of switchCase.consequent) {
          collectReturnExpressionTypesFromStatement(checker, consequent, collected);
        }
      }
      return;
    case NodeKind.TryStatement: {
      const tryStatement = statement as TryStatement;
      collectReturnExpressionTypesFromStatement(checker, tryStatement.tryBlock, collected);
      if (tryStatement.catchClause) {
        collectReturnExpressionTypesFromStatement(checker, tryStatement.catchClause.body, collected);
      }
      if (tryStatement.finallyBlock) {
        collectReturnExpressionTypesFromStatement(checker, tryStatement.finallyBlock, collected);
      }
      return;
    }
    case NodeKind.DeferStatement:
      return;
    default:
      return;
  }
}

function collectReturnExpressionTypesFromExpression(checker: TypeChecker, expression: Expr, collected: AnalysisType[]): void {
  const pending: Node[] = [expression];
  const visited = new WeakSet<object>();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    if (
      node instanceof ArrowFunctionExpression ||
      node instanceof FunctionExpression ||
      node instanceof ClassExpression
    ) {
      continue;
    }
    if (node instanceof ReturnStatement) {
      collected.push(node.expression
        ? returnExpressionType(checker, node.expression)
        : builtinType("undefined"));
    }
    const children = childNodes(node);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push(children[index]!);
    }
  }
}

export function returnExpressionIsAssignable(
  checker: TypeChecker,
  actualReturnType: AnalysisType,
  expectedReturnType: AnalysisType,
  asyncReturnValueType: AnalysisType | null,
  inAsync: boolean = false
): boolean {
  if (checker.isTypeAssignable(actualReturnType, expectedReturnType)) {
    return true;
  }
  if (!inAsync) {
    return false;
  }
  return checker.isTypeAssignable(
    awaitedUtilityType(actualReturnType),
    asyncReturnValueType ?? expectedReturnType
  );
}

export function asyncReturnValueIsOptional(
  checker: TypeChecker,
  expectedReturnType: AnalysisType,
  asyncReturnValueType: AnalysisType | null
): boolean {
  return asyncReturnValueType
    ? returnValueIsOptional(checker, asyncReturnValueType)
    : returnValueIsOptional(checker, expectedReturnType);
}

export function reportMissingReturnPath(checker: TypeChecker, body: BlockStatement, returnType: AnalysisType, node: Node, inAsync: boolean = false, inGenerator: boolean = false): void {
  if (inGenerator) return; // generators don't need explicit returns
  const asyncReturnValueType = inAsync ? getAsyncReturnValueType(returnType) : null;
  if (
    isUnknownType(returnType) ||
    (inAsync
      ? asyncReturnValueIsOptional(checker, returnType, asyncReturnValueType)
      : returnValueIsOptional(checker, returnType)) ||
    statementListAlwaysExits(body.body, checker.callDoesNotReturn, checker.switchCoversLiteralType)
  ) {
    return;
  }
  checker.issues.push({
    message: "Not all code paths return a value",
    node,
    code: ANALYSIS_ISSUE_CODES.NOT_ALL_CODE_PATHS_RETURN
  });
}
