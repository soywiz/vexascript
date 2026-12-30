import {
  accessorPartner, AnnotationApplication, AnnotationStatement, ClassExpression, ClassMethodMember,
  ClassStatement, ExportStatement, Expr, ExprStatement, NamedArgument, nodeStartOffset, Statement
} from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { Scope } from "./model";
import {
  type AnalysisType, BuiltinType, FunctionType, NamedType, UNKNOWN_TYPE, isUnknownType, typeToString,
  LiteralType
} from "./types";
import type { TypeChecker } from "./TypeChecker";

export function decoratorContextTarget(name: string): string | undefined {
  const match = /^Class(Method|Getter|Setter|Accessor|Field)?DecoratorContext$/.exec(name);
  return match ? match[1]?.toLowerCase() ?? "class" : undefined;
}

export function checkNodeAnnotations(checker: TypeChecker, statement: Statement, scope: Scope): void {
  for (const annotation of statement.annotations ?? []) {
    visitAnnotationApplication(checker, annotation, scope, statement instanceof ClassStatement || statement instanceof ClassExpression ? "class" : undefined);
  }
}

function validateDecoratorSignature(checker: TypeChecker, annotation: AnnotationApplication, value: AnalysisType, target: string): void {
  const node = annotation.name;
  if (target === "constructor") {
    checker.issues.push({ message: "Decorators cannot be applied to constructors", node });
    return;
  }
  const primitive = (type: AnalysisType): boolean => type instanceof LiteralType ||
    (type instanceof BuiltinType && ["string", "number", "boolean", "int", "null", "bigint", "symbol"].includes(type.name));
  if (primitive(value) || (value instanceof BuiltinType && (value.name === "void" || value.name === "undefined"))) {
    checker.issues.push({ message: "A decorator must be a function", node });
    return;
  }
  if (!(value instanceof FunctionType)) return;
  const arity = !checker.experimentalDecorators ? 2 : target === "class" ? 1 : target === "field" ? 2 : 3;
  let required = 0;
  for (let i = 0; i < value.parameters.length; i++) {
    const parameter = value.parameters[i]!;
    if (!parameter.optional && !parameter.rest) required = i + 1;
  }
  if (required > arity) {
    checker.issues.push({ message: `The ${target} decorator requires ${required} arguments but receives ${arity}`, node });
    return;
  }
  const context = value.parameters[1]?.type;
  if (!checker.experimentalDecorators && context instanceof NamedType) {
    const kind = decoratorContextTarget(context.name);
    if (kind && kind !== target) {
      checker.issues.push({ message: `${context.name} is incompatible with decorator target '${target}'`, node });
      return;
    }
  }
  // Classic field and parameter decorators ignore the return value.
  if (primitive(value.returnType) && !(checker.experimentalDecorators && (target === "field" || target === "parameter"))) {
    checker.issues.push({ message: `The ${target} decorator cannot return a primitive value`, node });
  }
}

export function validateClassicTargets(checker: TypeChecker, owner: ClassStatement | ClassExpression): void {
  if (!checker.experimentalDecorators || !checker.validateTypes) return;
  const expression = owner instanceof ClassExpression && !checker.program.body.some(statement =>
    statement instanceof ExportStatement && statement.isDefault &&
    statement.declaration instanceof ExprStatement && statement.declaration.expression === owner);
  const runtimeDecorator = (items: AnnotationApplication[] | undefined): AnnotationApplication | undefined =>
    items?.find(item => checker.expressionTypes.has(item));
  const invalidExpression = "Classic decorators cannot be applied to class expressions";
  const classDecorator = runtimeDecorator(owner.annotations);
  if (expression && classDecorator) checker.issues.push({ message: invalidExpression, node: classDecorator.name });
  for (const member of owner.members) {
    const decorator = runtimeDecorator(member.annotations);
    if (!decorator) continue;
    if (expression) {
      checker.issues.push({ message: invalidExpression, node: decorator.name });
    } else if (member.name.name.startsWith("#")) {
      checker.issues.push({ message: "Classic decorators cannot be applied to private identifiers", node: decorator.name });
    } else if (member instanceof ClassMethodMember && member.accessorKind) {
      const partner = accessorPartner(owner, member);
      if (partner && runtimeDecorator(partner.annotations) && owner.members.indexOf(partner) < owner.members.indexOf(member)) {
        checker.issues.push({ message: "Only one accessor in a get/set pair may have classic decorators", node: decorator.name });
      }
    }
  }
}

export function visitAnnotationApplication(checker: TypeChecker, annotation: AnnotationApplication, scope: Scope, target?: string): void {
  const usageOffset = nodeStartOffset(annotation.name);
  const symbol = checker.resolve(annotation.name.name, scope, usageOffset);
  if (symbol?.kind === "annotation") {
    checker.recordIdentifierResolution(annotation.name, symbol);
  }
  const declaration = annotation.path || annotation.expression ? null : resolveAnnotation(checker, annotation.name.name);
  if (!declaration && target && (annotation.expression || symbol || !checker.validateTypes)) {
    // Preserve the distinction across lowering. Compile-time annotations
    // visit only their arguments, runtime decorators are value expressions.
    const value = checker.visitExpression(annotation.decoratorExpression(), scope);
    checker.expressionTypes.set(annotation, value);
    if (checker.validateTypes) validateDecoratorSignature(checker, annotation, value, target);
    return;
  }
  if (!checker.validateTypes) return;
  if (!declaration) {
    checker.issues.push({
      message: `Unknown annotation '${annotation.name.name}'`,
      node: annotation.name
    });
    for (const argument of annotation.args) {
      checker.visitExpression(argument, scope);
    }
    return;
  }
  const parameterTypes = declaration.parameters.map((parameter): AnalysisType =>
    checker.resolveTypeAnnotation(parameter.typeAnnotation, scope) ?? UNKNOWN_TYPE
  );
  const argumentTypes = annotation.args.map((argument): AnalysisType => checker.visitExpression(argument, scope));
  if (annotation.args.some((arg) => arg instanceof NamedArgument)) {
    checkNamedAnnotationArguments(checker, annotation, declaration, parameterTypes, argumentTypes);
  } else {
    checkPositionalAnnotationArguments(checker, annotation, declaration, parameterTypes, argumentTypes);
  }
}

function checkPositionalAnnotationArguments(
  checker: TypeChecker,
  annotation: AnnotationApplication,
  declaration: AnnotationStatement,
  parameterTypes: AnalysisType[],
  argumentTypes: AnalysisType[]
): void {
  const restParameter = declaration.parameters.at(-1)?.rest === true
    ? declaration.parameters.at(-1)
    : undefined;
  const fixedParameterCount: number = restParameter
    ? declaration.parameters.length - 1
    : declaration.parameters.length;
  const requiredCount = declaration.parameters.filter((parameter) =>
    parameter.defaultValue === undefined && parameter.rest !== true).length;
  const providedCount = annotation.args.length;
  const totalCount = declaration.parameters.length;

  if (providedCount < requiredCount) {
    checker.issues.push({
      message: `Expected at least ${requiredCount} argument(s), but got ${providedCount}`,
      node: annotation.name
    });
  } else if (!restParameter && providedCount > totalCount) {
    checker.issues.push({
      message: `Expected at most ${totalCount} argument(s), but got ${providedCount}`,
      node: annotation.name
    });
    for (let index = totalCount; index < providedCount; index += 1) {
      checker.issues.push({
        message: `Unexpected argument ${index + 1}; annotation expects at most ${totalCount} argument(s)`,
        node: annotation.args[index] ?? annotation.name
      });
    }
  }

  const comparableCount = restParameter
    ? argumentTypes.length
    : Math.min(argumentTypes.length, parameterTypes.length);
  for (let index = 0; index < comparableCount; index += 1) {
    const restIndex: number = index - fixedParameterCount;
    const expectedType = restParameter && index >= fixedParameterCount
      ? checker.restParameterExpectedTypeAt(parameterTypes.at(-1) ?? UNKNOWN_TYPE, restIndex)
      : parameterTypes[index] ?? UNKNOWN_TYPE;
    const parameter = declaration.parameters[Math.min(index, declaration.parameters.length - 1)];
    const name = parameter ? bindingNameText(parameter.name) : `arg${index + 1}`;
    checkAnnotationArgument(checker, annotation.args[index]!, argumentTypes[index]!, expectedType, name, index + 1);
  }
}

function checkNamedAnnotationArguments(
  checker: TypeChecker,
  annotation: AnnotationApplication,
  declaration: AnnotationStatement,
  parameterTypes: AnalysisType[],
  argumentTypes: AnalysisType[]
): void {
  const names = declaration.parameters.map((parameter) => bindingNameText(parameter.name));
  const covered = new Set<number>();
  let seenNamed = false;
  for (let index = 0; index < annotation.args.length; index++) {
    const argument = annotation.args[index]!;
    const actual = argumentTypes[index]!;
    if (argument instanceof NamedArgument) {
      seenNamed = true;
      const name = argument.name.name;
      const position = names.indexOf(name);
      if (position === -1) {
        checker.issues.push({ message: `Unknown named argument '${name}'`, node: argument.name });
        continue;
      }
      if (covered.has(position)) {
        checker.issues.push({ message: `Duplicate named argument '${name}'`, node: argument.name });
        continue;
      }
      covered.add(position);
      checkAnnotationArgument(checker, argument, actual, parameterTypes[position]!, name, 0);
    } else if (seenNamed) {
      checker.issues.push({ message: "Positional arguments cannot follow named arguments", node: argument });
    } else if (index >= names.length) {
      checker.issues.push({
        message: `Unexpected argument ${index + 1}; annotation expects at most ${names.length} argument(s)`,
        node: argument
      });
    } else {
      covered.add(index);
      checkAnnotationArgument(checker, argument, actual, parameterTypes[index]!, names[index]!, index + 1);
    }
  }
  for (let index = 0; index < declaration.parameters.length; index++) {
    const parameter = declaration.parameters[index]!;
    if (!covered.has(index) && parameter.defaultValue === undefined && !parameter.rest) {
      checker.issues.push({ message: `Missing named argument '${names[index]}'`, node: annotation.name });
    }
  }
}

function checkAnnotationArgument(
  checker: TypeChecker,
  node: Expr,
  actual: AnalysisType,
  expected: AnalysisType,
  name: string,
  index: number
): void {
  if (isUnknownType(expected) || isUnknownType(actual) || checker.isCallArgumentAssignable(actual, expected)) return;
  const label = index === 0 ? "Argument" : `Argument ${index}`;
  checker.issues.push({
    message: `${label} of type '${typeToString(actual)}' is not assignable to parameter '${name}' of type '${typeToString(expected)}'`,
    node
  });
  checker.reportNestedMismatchContext(actual, expected, node);
}

function resolveAnnotation(checker: TypeChecker, name: string): AnnotationStatement | null {
  return checker.annotationStatementsByName.get(name) ?? null;
}
