import {
  ArrayHole, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BinaryExpression,
  BlockStatement, CallExpression, ConditionalExpression, DoWhileStatement, Expr, ExprStatement, ForStatement,
  FunctionExpression, FunctionStatement, Identifier, IfStatement, JsxElement, JsxExpressionContainer,
  JsxFragment, MemberExpression, NamedArgument, NodeKind, nodeStartOffset, NonNullExpression, ObjectLiteral,
  ObjectProperty, ObjectSpreadProperty, SatisfiesExpression, SpreadExpression, Statement, UnaryExpression,
  WhileStatement
} from "compiler/syntax/ast";
import { Scope } from "./model";
import {
  type AnalysisType, FunctionType, NamedType, UNKNOWN_TYPE, functionType, isSameType, isUnknownType, namedType,
  namedTypeArgument
} from "./types";
import { declarationIndexForStatements } from "./declarationIndex";
import { isAsyncLike } from "./controlFlow";
import { combineTypes } from "./typeOperations";
import { isGeneratorTypeName, iterableElement } from "./iteration";
import { updateSymbolType } from "./scopeBindings";
import type { TypeChecker } from "./TypeChecker";

export function expectedYieldType(checker: TypeChecker): AnalysisType | null {
  const flow = checker.activeFlowContext();
  const returnType = flow.inGenerator === true ? flow.expectedReturnType : undefined;
  if (!returnType || isUnknownType(returnType)) {
    return null;
  }
  if (
    returnType instanceof NamedType &&
    isGeneratorTypeName(returnType.name, flow.inAsync === true)
  ) {
    const elementType = namedTypeArgument(returnType, 0);
    return elementType && !isUnknownType(elementType) ? elementType : null;
  }
  return returnType;
}

function generatorFunctionForCall(checker: TypeChecker, expression: Expr, scope?: Scope): FunctionStatement | null {
  if (!(expression instanceof CallExpression) || !(expression.callee instanceof Identifier)) {
    return null;
  }
  const identifier = expression.callee as Identifier;
  const candidate = checker.functionStatementsByName.get(identifier.name);
  if (!candidate || candidate.generator !== true) {
    return null;
  }
  if (scope) {
    const symbol = checker.resolve(identifier.name, scope, nodeStartOffset(identifier));
    if (symbol?.node !== candidate.name) {
      return null;
    }
  }
  return candidate;
}

function delegatedYieldElementType(
  checker: TypeChecker,
  expression: Expr,
  expressionType: AnalysisType,
  scope?: Scope
): AnalysisType {
  const generator = generatorFunctionForCall(checker, expression, scope);
  if (generator) {
    const inferenceIndex = checker.generatorInferenceFunctions.indexOf(generator);
    if (inferenceIndex >= 0) {
      return checker.generatorInferenceElementTypes[inferenceIndex] ?? UNKNOWN_TYPE;
    }
    const declarationScope = checker.bound.scopeByNode.get(generator)?.parent;
    const symbolType = declarationScope?.symbols.get(generator.name.name)?.type;
    if (symbolType instanceof FunctionType) {
      return iterableElement(symbolType.returnType);
    }
  }
  return iterableElement(expressionType);
}

export function resolveGeneratorTypes(checker: TypeChecker): void {
  const functions = declarationIndexForStatements(checker.program.body).functions.filter((statement) =>
    statement.generator === true &&
    !statement.returnType &&
    !statement.receiverType &&
    checker.functionStatementsByName.get(statement.name.name) === statement
  );
  if (functions.length === 0) {
    return;
  }

  const elementTypes = functions.map((statement) => {
    const declarationScope = checker.bound.scopeByNode.get(statement)?.parent;
    const symbolType = declarationScope?.symbols.get(statement.name.name)?.type;
    return symbolType instanceof FunctionType
      ? iterableElement(symbolType.returnType)
      : UNKNOWN_TYPE;
  });

  checker.generatorInferenceFunctions = functions;
  checker.generatorInferenceElementTypes = elementTypes;
  try {
    for (let pass = 0; pass <= functions.length; pass += 1) {
      let changed = false;
      for (let index = 0; index < functions.length; index += 1) {
        const inferredType = inferYieldTypeFromBlock(checker, functions[index]!.body);
        if (isUnknownType(inferredType) || isSameType(inferredType, elementTypes[index]!)) {
          continue;
        }
        elementTypes[index] = inferredType;
        changed = true;
      }
      if (!changed) {
        break;
      }
    }

    for (let index = 0; index < functions.length; index += 1) {
      const statement = functions[index]!;
      const elementType = elementTypes[index]!;
      if (isUnknownType(elementType)) {
        continue;
      }
      const functionScope = checker.bound.scopeByNode.get(statement);
      const declarationScope = functionScope?.parent;
      if (!functionScope || !declarationScope) {
        continue;
      }
      const returnType = namedType(
        isAsyncLike(statement.async, statement.sync) ? "AsyncGenerator" : "Generator",
        [elementType]
      );
      const signature = declarationScope.symbols.get(statement.name.name)?.type;
      if (signature instanceof FunctionType) {
        updateSymbolType(declarationScope, statement.name.name, functionType(
          signature.parameters, returnType, signature.typeParameters, signature.typeParameterConstraints,
          signature.typeParameterDefaults, signature.assertion, signature.constTypeParameters
        ));
      }
    }
  } finally {
    checker.generatorInferenceFunctions = [];
    checker.generatorInferenceElementTypes = [];
  }
}

export function validatePendingYieldTypes(checker: TypeChecker): void {
  for (const validation of checker.pendingYieldValidations) {
    const expressionType = checker.expressionTypes.get(validation.expression.argument) ?? UNKNOWN_TYPE;
    const yieldedType = validation.expression.operator === "yield*"
      ? delegatedYieldElementType(checker, validation.expression.argument, expressionType, validation.scope)
      : expressionType;
    if (
      !isUnknownType(yieldedType) &&
      !checker.isTypeAssignable(yieldedType, validation.declaredType)
    ) {
      checker.reportTypeMismatch(yieldedType, validation.declaredType, validation.expression.argument);
    }
  }
}

export function inferYieldTypeFromBlock(checker: TypeChecker, body: BlockStatement): AnalysisType {
  const yieldTypes = collectYieldTypesFromStatements(checker, body.body);
  if (yieldTypes.length === 0) return UNKNOWN_TYPE;
  return combineTypes(yieldTypes);
}

function collectYieldTypesFromStatements(checker: TypeChecker, statements: Statement[]): AnalysisType[] {
  const collected: AnalysisType[] = [];
  for (const statement of statements) {
    collectYieldTypesFromStatement(checker, statement, collected);
  }
  return collected;
}

function collectYieldTypesFromStatement(checker: TypeChecker, statement: Statement, collected: AnalysisType[]): void {
  if (statement instanceof ExprStatement) {
    collectYieldTypesFromExpression(checker, (statement as ExprStatement).expression, collected);
  } else if (statement instanceof BlockStatement) {
    for (const t of collectYieldTypesFromStatements(checker, (statement as BlockStatement).body)) collected.push(t);
  } else if (statement instanceof IfStatement) {
    const ifStmt = statement as IfStatement;
    collectYieldTypesFromStatement(checker, ifStmt.thenBranch, collected);
    if (ifStmt.elseBranch) collectYieldTypesFromStatement(checker, ifStmt.elseBranch, collected);
  } else if (statement instanceof ForStatement) {
    collectYieldTypesFromStatement(checker, (statement as ForStatement).body, collected);
  } else if (statement instanceof WhileStatement) {
    collectYieldTypesFromStatement(checker, (statement as WhileStatement).body, collected);
  } else if (statement instanceof DoWhileStatement) {
    collectYieldTypesFromStatement(checker, (statement as DoWhileStatement).body, collected);
  }
}

function collectYieldTypesFromExpression(checker: TypeChecker, expr: Expr | JsxExpressionContainer, collected: AnalysisType[]): void {
  if (expr instanceof JsxExpressionContainer) {
    collectYieldTypesFromExpression(checker, expr.expression, collected);
    return;
  }
  switch (expr.kind) {
    case NodeKind.UnaryExpression: {
      const unary = expr as UnaryExpression;
      if (unary.operator === "yield" || unary.operator === "yield*") {
        const expressionType = checker.expressionTypes.get(unary.argument);
        const yieldedType = expressionType && unary.operator === "yield*"
          ? delegatedYieldElementType(checker, unary.argument, expressionType)
          : expressionType;
        if (yieldedType && !isUnknownType(yieldedType)) {
          collected.push(yieldedType);
        }
      }
      collectYieldTypesFromExpression(checker, unary.argument, collected);
      return;
    }
    case NodeKind.BinaryExpression:
      collectYieldTypesFromExpression(checker, (expr as BinaryExpression).left, collected);
      collectYieldTypesFromExpression(checker, (expr as BinaryExpression).right, collected);
      return;
    case NodeKind.AssignmentExpression:
      collectYieldTypesFromExpression(checker, (expr as AssignmentExpression).left, collected);
      collectYieldTypesFromExpression(checker, (expr as AssignmentExpression).right, collected);
      return;
    case NodeKind.MemberExpression:
      collectYieldTypesFromExpression(checker, (expr as MemberExpression).object, collected);
      collectYieldTypesFromExpression(checker, (expr as MemberExpression).property, collected);
      return;
    case NodeKind.CallExpression:
      collectYieldTypesFromExpression(checker, (expr as CallExpression).callee, collected);
      for (const argument of (expr as CallExpression).args) {
        collectYieldTypesFromExpression(checker, argument, collected);
      }
      return;
    case NodeKind.ConditionalExpression:
      collectYieldTypesFromExpression(checker, (expr as ConditionalExpression).test, collected);
      collectYieldTypesFromExpression(checker, (expr as ConditionalExpression).consequent, collected);
      collectYieldTypesFromExpression(checker, (expr as ConditionalExpression).alternate, collected);
      return;
    case NodeKind.ArrayLiteral:
      for (const element of (expr as ArrayLiteral).elements) {
        if (!(element instanceof ArrayHole)) {
          collectYieldTypesFromExpression(checker, element, collected);
        }
      }
      return;
    case NodeKind.ObjectLiteral:
      for (const property of (expr as ObjectLiteral).properties) {
        if (property instanceof ObjectSpreadProperty) {
          collectYieldTypesFromExpression(checker, (property as ObjectSpreadProperty).argument, collected);
          continue;
        }
        const objectProperty = property as ObjectProperty;
        collectYieldTypesFromExpression(checker, objectProperty.key, collected);
        collectYieldTypesFromExpression(checker, objectProperty.value, collected);
      }
      return;
    case NodeKind.SpreadExpression:
      collectYieldTypesFromExpression(checker, (expr as SpreadExpression).argument, collected);
      return;
    case NodeKind.NamedArgument:
      collectYieldTypesFromExpression(checker, (expr as NamedArgument).value, collected);
      return;
    case NodeKind.NonNullExpression:
      collectYieldTypesFromExpression(checker, (expr as NonNullExpression).expression, collected);
      return;
    case NodeKind.AsExpression:
      collectYieldTypesFromExpression(checker, (expr as AsExpression).expression, collected);
      return;
    case NodeKind.SatisfiesExpression:
      collectYieldTypesFromExpression(checker, (expr as SatisfiesExpression).expression, collected);
      return;
    case NodeKind.ArrowFunctionExpression: {
      const arrow = expr as ArrowFunctionExpression;
      if (arrow.body instanceof BlockStatement) {
        for (const statement of (arrow.body as BlockStatement).body) {
          collectYieldTypesFromStatement(checker, statement, collected);
        }
      } else {
        collectYieldTypesFromExpression(checker, arrow.body as Expr, collected);
      }
      return;
    }
    case NodeKind.FunctionExpression:
      for (const statement of (expr as FunctionExpression).body.body) {
        collectYieldTypesFromStatement(checker, statement, collected);
      }
      return;
    case NodeKind.JsxElement:
      for (const child of (expr as JsxElement).children) {
        if (child instanceof JsxExpressionContainer || child instanceof JsxElement || child instanceof JsxFragment) {
          collectYieldTypesFromExpression(checker, child, collected);
        }
      }
      return;
    case NodeKind.JsxFragment:
      for (const child of (expr as JsxFragment).children) {
        if (child instanceof JsxExpressionContainer || child instanceof JsxElement || child instanceof JsxFragment) {
          collectYieldTypesFromExpression(checker, child, collected);
        }
      }
      return;
    default:
      return;
  }
}
