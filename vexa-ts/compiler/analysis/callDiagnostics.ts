import {
  CallExpression, ClassStatement, MemberExpression, NamedArgument, NewExpression, SpreadExpression
} from "compiler/syntax/ast";
import type { Expr, Node } from "compiler/syntax/ast";
import { AnalysisSymbol, Scope } from "./model";
import { type AnalysisType, FunctionType, NamedType, namedType, UNKNOWN_TYPE, isUnknownType, typeToString } from "./types";
import { iterableElement } from "./iteration";
import { expectedTypeForFunctionParameter } from "./callParameters";
import type { TypeChecker } from "./TypeChecker";

export function validateExplicitTypeArgumentArity(
  checker: TypeChecker,
  typeParameterCount: number,
  typeArgumentCount: number,
  node: Node
): void {
  if (typeArgumentCount <= typeParameterCount) {
    return;
  }
  checker.issues.push({
    message: `Expected at most ${typeParameterCount} type argument(s), but got ${typeArgumentCount}`,
    node
  });
}

export function validateCallArguments(
  checker: TypeChecker,
  call: CallExpression | NewExpression,
  calleeType: FunctionType,
  argumentTypes: AnalysisType[]
): void {
  const diagnosticNode = call.callee instanceof MemberExpression
    ? (call.callee as MemberExpression).property
    : call instanceof CallExpression
      ? call
      : call.callee;
  const args = call.args ?? [];
  if (args.some(argument => argument instanceof NamedArgument)) {
    validateNamedCallArguments(checker, args, diagnosticNode, calleeType, argumentTypes);
    return;
  }
  const lastParameter = calleeType.parameters[calleeType.parameters.length - 1];
  const restParameter = lastParameter?.rest ? lastParameter : undefined;
  const fixedParameters = restParameter ? calleeType.parameters.slice(0, -1) : calleeType.parameters;
  const requiredCount = fixedParameters.filter((parameter) => !checker.isOmittableFunctionParameter(parameter)).length;
  const providedCount = argumentTypes.length;
  const totalCount = fixedParameters.length;

  if (providedCount < requiredCount) {
    checker.issues.push({
      message: `Expected at least ${requiredCount} argument(s), but got ${providedCount}`,
      node: diagnosticNode
    });
  } else if (!restParameter && providedCount > totalCount) {
    checker.issues.push({
      message: `Expected at most ${totalCount} argument(s), but got ${providedCount}`,
      node: diagnosticNode
    });
    for (let index = totalCount; index < providedCount; index += 1) {
      checker.issues.push({
        message: `Unexpected argument ${index + 1}; function expects at most ${totalCount} argument(s)`,
        node: args[index] ?? call
      });
    }
  }

  const comparableCount: number = restParameter ? providedCount : Math.min(providedCount, totalCount);
  for (let index = 0; index < comparableCount; index += 1) {
    const argumentExpression = args[index];
    const parameter = fixedParameters[index] ?? restParameter;
    if (!parameter) {
      continue;
    }
    const argumentType = argumentTypes[index]!;
    const expectedType = restParameter && index >= fixedParameters.length
      ? checker.restParameterExpectedTypeAt(restParameter.type, index - fixedParameters.length)
      : expectedTypeForFunctionParameter(parameter);
    const rawComparableArgumentType = argumentExpression instanceof SpreadExpression
      ? iterableElement(argumentType)
      : argumentType;
    const comparableArgumentType = checker.effectiveArgumentTypeForValidation(
      argumentExpression,
      rawComparableArgumentType,
      expectedType
    );
    if (isUnknownType(expectedType) || isUnknownType(comparableArgumentType)) {
      continue;
    }
    if (checker.isCallArgumentAssignable(comparableArgumentType, expectedType)) {
      continue;
    }

    checker.issues.push({
      message: `Argument ${index + 1} of type '${typeToString(comparableArgumentType)}' is not assignable to parameter '${parameter.name}' of type '${typeToString(expectedType)}'`,
      node: argumentExpression ?? call
    });
    if (argumentExpression) {
      checker.reportNestedMismatchContext(comparableArgumentType, expectedType, argumentExpression);
    }
  }
}

/**
 * Validates a call whose arguments include named arguments. Each named
 * argument is matched to the parameter sharing its name; positional
 * arguments fill parameters left to right. Reports unknown parameter names,
 * duplicate assignments, missing required parameters and per-argument type
 * mismatches.
 */
function validateNamedCallArguments(
  checker: TypeChecker,
  args: Expr[],
  diagnosticNode: Node,
  calleeType: FunctionType,
  argumentTypes: AnalysisType[]
): void {
  const parameters = calleeType.parameters;
  const parameterIndexByName = new Map<string, number>();
  parameters.forEach((parameter, index) => parameterIndexByName.set(parameter.name, index));
  const lastParameter = parameters[parameters.length - 1];
  const restParameter = lastParameter?.rest ? lastParameter : undefined;
  const provided = new Set<number>();
  let positionalIndex = 0;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const argumentType = argumentTypes[index] ?? UNKNOWN_TYPE;
    let parameterIndex: number;
    let parameter: (typeof parameters)[number] | undefined;

    if (argument instanceof NamedArgument) {
      const name = (argument as NamedArgument).name.name;
      const resolvedIndex = parameterIndexByName.get(name);
      if (resolvedIndex === undefined) {
        checker.issues.push({
          message: `No parameter named '${name}'`,
          node: (argument as NamedArgument).name
        });
        continue;
      }
      parameterIndex = resolvedIndex;
      parameter = parameters[resolvedIndex];
    } else {
      parameterIndex = positionalIndex;
      parameter = parameters[positionalIndex] ?? restParameter;
      positionalIndex += 1;
    }

    if (parameter !== restParameter && provided.has(parameterIndex)) {
      checker.issues.push({
        message: `Parameter '${parameter?.name ?? String(parameterIndex)}' specified more than once`,
        node: argument
      });
    }
    provided.add(parameterIndex);

    if (!parameter) {
      continue;
    }
    const valueNode = argument instanceof NamedArgument ? (argument as NamedArgument).value : argument;
    const comparableArgumentType = valueNode instanceof SpreadExpression
      ? iterableElement(argumentType)
      : argumentType;
    const expectedType = expectedTypeForFunctionParameter(parameter);
    const effectiveArgumentType = checker.effectiveArgumentTypeForValidation(
      valueNode,
      comparableArgumentType,
      expectedType
    );
    if (isUnknownType(expectedType) || isUnknownType(effectiveArgumentType)) {
      continue;
    }
    if (checker.isCallArgumentAssignable(effectiveArgumentType, expectedType)) {
      continue;
    }
    checker.issues.push({
      message: `Argument of type '${typeToString(effectiveArgumentType)}' is not assignable to parameter '${parameter.name}' of type '${typeToString(expectedType)}'`,
      node: valueNode
    });
    checker.reportNestedMismatchContext(effectiveArgumentType, expectedType, valueNode);
  }

  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = parameters[index]!;
    if (parameter.optional || parameter.rest || provided.has(index)) {
      continue;
    }
    checker.issues.push({
      message: `Missing required argument for parameter '${parameter.name}'`,
      node: diagnosticNode
    });
  }
}

export function validateBaseConstructorCall(checker: TypeChecker, statement: ClassStatement, scope: Scope): void {
  if (!statement.extendsType || (!statement.primaryConstructorParameters && !statement.extendsArguments)) return;
  const parameterSymbols = new Map<string, AnalysisSymbol>();
  for (const parameter of statement.primaryConstructorParameters ?? []) {
    const parameterType = checker.resolveTypeAnnotation(parameter.typeAnnotation, scope)
      ?? (parameter.defaultValue ? checker.visitExpression(parameter.defaultValue, scope) : UNKNOWN_TYPE);
    parameterSymbols.set(parameter.name.name, new AnalysisSymbol(
      parameter.name.name,
      "parameter",
      parameter.name,
      -1,
      parameter.isReadonly === true || parameter.declarationKind === "const" || parameter.declarationKind === "val",
      false,
      undefined,
      undefined,
      parameterType,
      typeToString(parameterType)
    ));
  }
  const constructorScope = new Scope(statement, parameterSymbols, [], scope.parent ?? scope);
  const name = statement.extendsType.name;
  const resolvedBaseType = checker.classStatementsByName.has(name) ? namedType(name) : checker.typeFromTypeNameLoose(name);
  if (resolvedBaseType instanceof NamedType) {
    const baseClass = checker.classStatementsByName.get(resolvedBaseType.name);
    if (baseClass) {
      const substitutions = checker.typeParameterSubstitutions(baseClass.typeParameters, resolvedBaseType);
      const constructorType = checker.substituteTypeParameters(
        checker.constructorFunctionType(baseClass, constructorScope),
        substitutions
      ) as FunctionType;
      const call = new NewExpression(statement.extendsType, statement.extendsArguments ?? []);
      const argumentTypes = checker.visitConstructorArgumentsWithContext(call, constructorScope, constructorType);
      if (checker.validateTypes) {
        validateCallArguments(checker, call, constructorType, argumentTypes);
      }
      return;
    }
  }
  for (const argument of statement.extendsArguments ?? []) checker.visitExpression(argument, constructorScope);
}
