import { bindingName } from "./annotations";
import { withVariableDelegateScope } from "./delegates";
import { emitExpression, emitListElement, type Emitter, statementCode } from "./emitter";
import { emitVarStatementBody, normalizeVarKind } from "./variables";
import {
  BlockStatement, Expr, ForStatement, Identifier, RangeExpression, Statement, TryStatement, VarStatement
} from "compiler/syntax/ast";
import { containsIdentifier, unusedIdentifierName } from "compiler/syntax/traversal";

export function block(e: Emitter, statement: BlockStatement): string {
  const body = withVariableDelegateScope(e, statement.body, scope => statement.body.map(child => mappedStatement(scope, child)));
  return body.length ? `{\n${body.join("\n")}\n}` : "{}";
}

export function mappedStatement(e: Emitter, statement: Statement): string {
  if (!e.blockStatements) return statementCode(e, statement);
  // Reserve the slot before emitting nested statements to keep source order.
  const pair = { statement, emitted: "" };
  e.blockStatements.push(pair);
  pair.emitted = statementCode(e, statement);
  return pair.emitted;
}

function emitForIteratorHeader(e: Emitter, iterator: ForStatement["iterator"]): string {
  if (!iterator) {
    return "";
  }

  if (iterator instanceof VarStatement) {
    const varStatement = iterator as VarStatement;
    return `${normalizeVarKind(varStatement.declarationKind)} ${emitVarStatementBody(e, varStatement)}`;
  }

  if (iterator instanceof Identifier) {
    return (iterator as Identifier).name;
  }

  return emitExpression(e, iterator as Expr);
}

function isAsyncFor(e: Emitter, statement: ForStatement): boolean {
  if (statement.isAwait) return true;
  // lowerProgram creates new ForStatement objects but copies firstToken by reference via copyNodeBounds,
  // so we match by firstToken identity rather than node identity.
  if (!statement.firstToken) return false;
  for (const node of e.asyncForStatements) {
    if ((node as { firstToken?: unknown }).firstToken === statement.firstToken) return true;
  }
  return false;
}

export function forLoop(e: Emitter, statement: ForStatement): string {
  if (statement.iterationKind && statement.iterator && statement.iterable) {
    const awaitPrefix = isAsyncFor(e, statement) ? "await " : "";
    if (statement.iterator instanceof Identifier) {
      const iteratorName = (statement.iterator as Identifier).name;
      // A reference to an existing binding is an expression. A fresh shorthand iterator is a declaration.
      if (e.sourceLanguage === "typescript" || e.expressionTypes?.has(statement.iterator)) {
        return `for ${awaitPrefix}(${iteratorName} ${statement.iterationKind} ${emitListElement(e, statement.iterable)}) ${statementCode(e, statement.body)}`;
      }
      return `for ${awaitPrefix}(const ${iteratorName} of ${emitListElement(e, statement.iterable)}) ${statementCode(e, statement.body)}`;
    }

    const header = emitForIteratorHeader(e, statement.iterator);
    const iterable = emitListElement(e, statement.iterable);
    if (statement.iterable instanceof RangeExpression && statement.iterator instanceof VarStatement &&
        statement.iterator.name instanceof Identifier && containsIdentifier(statement.iterable, statement.iterator.name.name)) {
      // Evaluate the source in the outer scope even when the loop shadows a bound.
      const item = unusedIdentifierName(statement, "$$rangeItem");
      return `for ${awaitPrefix}(const ${item} of ${iterable}) { ${header} = ${item}; ${statementCode(e, statement.body)} }`;
    }
    return `for ${awaitPrefix}(${header} ${statement.iterationKind} ${iterable}) ${statementCode(e, statement.body)}`;
  }

  const initializer = statement.initializer
    ? statement.initializer instanceof VarStatement
      ? `${normalizeVarKind((statement.initializer as VarStatement).declarationKind)} ${emitVarStatementBody(e, statement.initializer as VarStatement)}`
      : emitExpression(e, statement.initializer as Expr)
    : "";
  const condition = statement.condition ? emitExpression(e, statement.condition) : "";
  const update = statement.update ? emitExpression(e, statement.update) : "";

  return `for (${initializer}; ${condition}; ${update}) ${statementCode(e, statement.body)}`;
}

export function tryStatementCode(e: Emitter, tryStatement: TryStatement): string {
  const tryPart = `try ${block(e, tryStatement.tryBlock)}`;
  const catchPart = tryStatement.catchClause
    ? tryStatement.catchClause.parameter
      ? ` catch (${bindingName(e, tryStatement.catchClause.parameter)}) ${block(e, tryStatement.catchClause.body)}`
      : ` catch ${block(e, tryStatement.catchClause.body)}`
    : "";
  const finallyPart = tryStatement.finallyBlock
    ? ` finally ${block(e, tryStatement.finallyBlock)}`
    : "";
  return `${tryPart}${catchPart}${finallyPart}`;
}
