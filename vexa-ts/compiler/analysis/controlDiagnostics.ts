import { BreakStatement, ContinueStatement, ReturnStatement, ThrowStatement } from "compiler/syntax/ast";
import { FlowContext, Scope } from "./model";
import { isUnknownType } from "./types";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { getAsyncReturnValueType } from "./promises";
import type { TypeChecker } from "./TypeChecker";
import {
  reportReturnTypeMismatch, returnValueIsOptional, returnExpressionIsAssignable, asyncReturnValueIsOptional
} from "./returns";

export function visitReturnControl(checker: TypeChecker, statement: ReturnStatement, scope: Scope, flow: FlowContext): void {
  if (!checker.isInsideFunction() && flow.expectedReturnType === undefined) {
    checker.issues.push({ message: "Illegal 'return' outside of a function", node: statement });
  }
  const expectedReturnType = flow.expectedReturnType;
  const preservesInferredReturnType = checker.preservesInferredContextualReturnType(expectedReturnType, scope);
  const asyncReturnValueType =
    flow.inAsync === true && expectedReturnType && !preservesInferredReturnType
      ? getAsyncReturnValueType(expectedReturnType)
      : null;
  if (statement.expression) {
    // A returned Promise is flattened by the surrounding async/sync function, so it is not
    // auto-awaited (mirroring plain `async` semantics).
    const actualReturnType = checker.visitExpression(
      statement.expression,
      scope,
      preservesInferredReturnType ? undefined : (asyncReturnValueType ?? expectedReturnType),
      true
    );
    if (
      expectedReturnType &&
      flow.contextualVoidReturn !== true &&
      !preservesInferredReturnType &&
      !isUnknownType(expectedReturnType) &&
      !isUnknownType(actualReturnType) &&
      !returnExpressionIsAssignable(checker, actualReturnType, expectedReturnType, asyncReturnValueType, flow.inAsync === true)
    ) {
      reportReturnTypeMismatch(checker, actualReturnType, expectedReturnType, statement);
    }
    return;
  }
  if (
    expectedReturnType &&
    !isUnknownType(expectedReturnType) &&
    !(flow.inAsync === true
      ? asyncReturnValueIsOptional(checker, expectedReturnType, asyncReturnValueType)
      : returnValueIsOptional(checker, expectedReturnType))
  ) {
    checker.issues.push({
      message: "A function whose declared return type is neither 'undefined' nor 'void' must return a value",
      node: statement,
      code: ANALYSIS_ISSUE_CODES.RETURN_VALUE_REQUIRED
    });
  }
}

export function visitThrowControl(checker: TypeChecker, statement: ThrowStatement, scope: Scope): void {
  checker.visitExpression(statement.expression, scope);
}

export function checkControlBranch(checker: TypeChecker, statement: ContinueStatement | BreakStatement, flow: FlowContext): void {
  const continuing = statement instanceof ContinueStatement;
  const label = statement.label;
  if (label) {
    const target = flow.labels?.find((candidate) => candidate.name === label.name);
    if (!target) {
      checker.issues.push({ message: `Undefined statement label '${label.name}'`, node: label });
    } else if (continuing && !target.allowsContinue) {
      checker.issues.push({ message: `Illegal 'continue' target '${label.name}' because the label does not reference a loop`, node: label });
    }
  } else if (continuing && flow.loopDepth <= 0) {
    checker.issues.push({ message: "Illegal 'continue' statement outside of a loop", node: statement });
  } else if (!continuing && flow.loopDepth <= 0 && flow.switchDepth <= 0) {
    checker.issues.push({ message: "Illegal 'break' statement outside of a loop or switch", node: statement });
  }
}
