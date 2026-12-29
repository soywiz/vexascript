import { BooleanLiteral, BreakStatement, ContinueStatement, DoWhileStatement, ExprStatement, ForStatement, LabeledStatement, NodeKind, WhileStatement } from "compiler/syntax/ast";
import type { BinaryExpression, BlockStatement, CommaExpression, ConditionalExpression, Expr, IfStatement, Node, Statement, SwitchStatement, TryStatement, WithStatement } from "compiler/syntax/ast";
import { childNodes } from "compiler/syntax/traversal";
/**
 * Control-flow predicates over AST nodes with optional expression analysis.
 */


type ExpressionExit = (expression: Expr) => boolean;
type ExhaustiveSwitch = (statement: SwitchStatement) => boolean;

export function isAsyncLike(asyncValue?: boolean, syncValue?: boolean): boolean {
  return asyncValue === true || syncValue === true;
}

export function statementAllowsLabeledContinue(statement: Statement): boolean {
  if (
    statement instanceof WhileStatement ||
    statement instanceof DoWhileStatement ||
    statement instanceof ForStatement
  ) {
    return true;
  }
  if (statement instanceof LabeledStatement) {
    return statementAllowsLabeledContinue((statement as LabeledStatement).body);
  }
  return false;
}

export function statementListPreventsSwitchFallthrough(statements: Statement[], exits?: ExpressionExit): boolean {
  for (const statement of statements) {
    if (statementPreventsSwitchFallthrough(statement, exits)) {
      return true;
    }
  }
  return false;
}

export function statementPreventsSwitchFallthrough(statement: Statement, exits?: ExpressionExit): boolean {
  switch (statement.kind) {
    case NodeKind.BreakStatement:
    case NodeKind.ContinueStatement:
    case NodeKind.ReturnStatement:
    case NodeKind.ThrowStatement:
      return true;
    case NodeKind.ExprStatement:
      return Boolean((statement as ExprStatement).expression) &&
        expressionPreventsFallthrough((statement as ExprStatement).expression, exits);
    case NodeKind.BlockStatement:
      return statementListPreventsSwitchFallthrough((statement as BlockStatement).body, exits);
    case NodeKind.IfStatement: {
      const conditional = statement as IfStatement;
      return (
        conditional.elseBranch !== undefined &&
        statementPreventsSwitchFallthrough(conditional.thenBranch, exits) &&
        statementPreventsSwitchFallthrough(conditional.elseBranch, exits)
      );
    }
    case NodeKind.TryStatement: {
      const tryStatement = statement as TryStatement;
      if (tryStatement.finallyBlock && statementPreventsSwitchFallthrough(tryStatement.finallyBlock, exits)) {
        return true;
      }
      return (
        statementPreventsSwitchFallthrough(tryStatement.tryBlock, exits) &&
        (tryStatement.catchClause === undefined ||
          statementPreventsSwitchFallthrough(tryStatement.catchClause.body, exits))
      );
    }
    case NodeKind.WithStatement:
      return statementPreventsSwitchFallthrough((statement as WithStatement).body, exits);
    case NodeKind.LabeledStatement:
      return statementPreventsSwitchFallthrough((statement as LabeledStatement).body, exits);
    default:
      return statementAlwaysExits(statement, exits);
  }
}

export function statementListAlwaysExits(
  statements: Statement[], exits?: ExpressionExit, exhaustiveSwitch?: ExhaustiveSwitch
): boolean {
  for (const statement of statements) {
    if (statementAlwaysExits(statement, exits, exhaustiveSwitch)) {
      return true;
    }
    if (statement instanceof BreakStatement || statement instanceof ContinueStatement) {
      return false;
    }
  }
  return false;
}

function loopHasEscapingBranch(node: Node, nestedTargets: number, labels: readonly string[]): boolean {
  if (node instanceof BreakStatement || node instanceof ContinueStatement) {
    if (node.label) {
      return !labels.includes(node.label.name);
    }
    return node instanceof BreakStatement && nestedTargets === 0;
  }
  switch (node.kind) {
    case NodeKind.ArrowFunctionExpression:
    case NodeKind.FunctionExpression:
    case NodeKind.FunctionStatement:
    case NodeKind.ClassExpression:
    case NodeKind.ClassStatement:
      return false;
    case NodeKind.LabeledStatement: {
      const { label, body } = node as LabeledStatement;
      return loopHasEscapingBranch(body, nestedTargets, [...labels, label.name]);
    }
    case NodeKind.WhileStatement:
    case NodeKind.ForStatement:
    case NodeKind.DoWhileStatement:
    case NodeKind.SwitchStatement:
      nestedTargets += 1;
      break;
  }
  return childNodes(node).some((child) => loopHasEscapingBranch(child, nestedTargets, labels));
}

export function statementAlwaysExits(
  statement: Statement, exits?: ExpressionExit, exhaustiveSwitch?: ExhaustiveSwitch
): boolean {
  switch (statement.kind) {
    case NodeKind.ReturnStatement:
    case NodeKind.ThrowStatement:
      return true;
    case NodeKind.ExprStatement:
      return Boolean((statement as ExprStatement).expression) &&
        expressionAlwaysExits((statement as ExprStatement).expression, exits, exhaustiveSwitch);
    case NodeKind.BlockStatement:
      return statementListAlwaysExits((statement as BlockStatement).body, exits, exhaustiveSwitch);
    case NodeKind.IfStatement: {
      const conditional = statement as IfStatement;
      return (
        conditional.elseBranch !== undefined &&
        statementAlwaysExits(conditional.thenBranch, exits, exhaustiveSwitch) &&
        statementAlwaysExits(conditional.elseBranch, exits, exhaustiveSwitch)
      );
    }
    case NodeKind.WhileStatement:
    case NodeKind.DoWhileStatement: {
      const loop = statement as WhileStatement | DoWhileStatement;
      return (loop.kind === NodeKind.DoWhileStatement && statementAlwaysExits(loop.body, exits, exhaustiveSwitch)) ||
        (loop.condition instanceof BooleanLiteral && loop.condition.value && !loopHasEscapingBranch(loop.body, 0, []));
    }
    case NodeKind.ForStatement: {
      const loop = statement as ForStatement;
      return !loop.iterationKind &&
        (loop.condition === undefined || loop.condition instanceof BooleanLiteral && loop.condition.value) &&
        !loopHasEscapingBranch(loop.body, 0, []);
    }
    case NodeKind.SwitchStatement: {
      const switchStatement = statement as SwitchStatement;
      if (!switchStatement.cases.some((branch) => branch.test === undefined) && !exhaustiveSwitch?.(switchStatement)) {
        return false;
      }
      for (let index = 0; index < switchStatement.cases.length; index += 1) {
        const consequent: Statement[] = [];
        let caseIndex = 0;
        for (const switchCase of switchStatement.cases) {
          if (caseIndex >= index) {
            for (const child of switchCase.consequent) consequent.push(child);
          }
          caseIndex += 1;
        }
        if (!statementListAlwaysExits(consequent, exits, exhaustiveSwitch)) return false;
      }
      return true;
    }
    case NodeKind.TryStatement: {
      const tryStatement = statement as TryStatement;
      if (tryStatement.finallyBlock && statementAlwaysExits(tryStatement.finallyBlock, exits, exhaustiveSwitch)) {
        return true;
      }
      return (
        statementAlwaysExits(tryStatement.tryBlock, exits, exhaustiveSwitch) &&
        (tryStatement.catchClause === undefined || statementAlwaysExits(tryStatement.catchClause.body, exits, exhaustiveSwitch))
      );
    }
    case NodeKind.DeferStatement:
      return false;
    case NodeKind.WithStatement:
      return statementAlwaysExits((statement as WithStatement).body, exits, exhaustiveSwitch);
    case NodeKind.LabeledStatement:
      return statementAlwaysExits((statement as LabeledStatement).body, exits, exhaustiveSwitch);
    default:
      return false;
  }
}

export function expressionPreventsFallthrough(expression: Expr, exits?: ExpressionExit): boolean {
  if (exits?.(expression)) return true;
  switch (expression.kind) {
    case NodeKind.ReturnStatement:
    case NodeKind.ThrowStatement:
    case NodeKind.BreakStatement:
    case NodeKind.ContinueStatement:
      return true;
    case NodeKind.IfStatement: {
      const conditional = expression as IfStatement;
      return conditional.elseBranch !== undefined &&
        statementPreventsSwitchFallthrough(conditional.thenBranch, exits) &&
        statementPreventsSwitchFallthrough(conditional.elseBranch, exits);
    }
    case NodeKind.ConditionalExpression: {
      const conditional = expression as ConditionalExpression;
      return expressionPreventsFallthrough(conditional.consequent, exits) &&
        expressionPreventsFallthrough(conditional.alternate, exits);
    }
    case NodeKind.CommaExpression:
      return (expression as CommaExpression).expressions.some((expression) => expressionPreventsFallthrough(expression, exits));
    case NodeKind.BinaryExpression: {
      const binary = expression as BinaryExpression;
      if (expressionPreventsFallthrough(binary.left, exits)) return true;
      return binary.operator !== "&&" && binary.operator !== "||" && binary.operator !== "??" &&
        expressionPreventsFallthrough(binary.right, exits);
    }
    default:
      return false;
  }
}

function expressionAlwaysExits(expression: Expr, exits?: ExpressionExit, exhaustiveSwitch?: ExhaustiveSwitch): boolean {
  if (exits?.(expression)) return true;
  switch (expression.kind) {
    case NodeKind.ReturnStatement:
    case NodeKind.ThrowStatement:
      return true;
    case NodeKind.IfStatement: {
      const conditional = expression as IfStatement;
      return conditional.elseBranch !== undefined &&
        statementAlwaysExits(conditional.thenBranch, exits, exhaustiveSwitch) &&
        statementAlwaysExits(conditional.elseBranch, exits, exhaustiveSwitch);
    }
    case NodeKind.ConditionalExpression: {
      const conditional = expression as ConditionalExpression;
      return expressionAlwaysExits(conditional.consequent, exits, exhaustiveSwitch) &&
        expressionAlwaysExits(conditional.alternate, exits, exhaustiveSwitch);
    }
    case NodeKind.CommaExpression:
      return (expression as CommaExpression).expressions.some((expression) => expressionAlwaysExits(expression, exits, exhaustiveSwitch));
    case NodeKind.BinaryExpression: {
      const binary = expression as BinaryExpression;
      if (expressionAlwaysExits(binary.left, exits, exhaustiveSwitch)) return true;
      return binary.operator !== "&&" && binary.operator !== "||" && binary.operator !== "??" &&
        expressionAlwaysExits(binary.right, exits, exhaustiveSwitch);
    }
    default:
      return false;
  }
}
