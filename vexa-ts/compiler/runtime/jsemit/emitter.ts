import hostIntrinsicExpressions from "../host-intrinsics.json";
import { hasRuntimeImports, type ModuleExtensionBindings } from "../jsmodule/implicitExports";
import { annotatedName, bindingName, functionName, inlineCall, type JavaScriptImplementationInfo } from "./annotations";
import { callArguments } from "./callArguments";
import { classWithName } from "./class";
import { array, comprehension } from "./comprehension";
import { block, forLoop, tryStatementCode } from "./control";
import { decoratorOptions, type DecoratorOptions, withDecoratorRuntime } from "./decorators";
import {
  classHasValueDelegateMember, collectVariableDelegateDeclarations, emitPropertyReferenceExpression,
  emitVariableDelegateAssignment, emitVariableDelegateUpdate, functionParameterBindingNames, read,
  type RuntimeVariableDelegateInfo, withVariableDelegateScope, withVariableDelegateShadows
} from "./delegates";
import { exportCode } from "./export";
import { foreignLibrary, foreignLibraryForClass } from "./foreignLibrary";
import { foreignStruct, foreignStructForClass, isForeignStructClass } from "./foreignStruct";
import { importCode } from "./import";
import { jsxCall, jsxProperties } from "./jsx";
import { lowerControlInitializer } from "./lowering";
import { capturedPatternTest, isStructuralMatcherPattern } from "./match";
import {
  emitEnumStatement, emitNamespaceStatement, enumLookup, runtimeEnumInfo, type RuntimeEnumInfo
} from "./namespace";
import {
  extensionPropertyWrite, nextGeneratedSymbol, nextOptionalAssignmentTemp, optionalAssignment,
  optionalAssignmentDeclaration, scopedBlock, withAssignmentTemps, withOptionalAssignmentScope
} from "./optionalAssignment";
import { variableStatement } from "./variables";
import { type ReceiverLambdaInfo } from "compiler/analysis/model";
import { parseObjectTypeAnnotation } from "compiler/analysis/typeNames";
import { removeNullishFromType } from "compiler/analysis/typeOperations";
import {
  type AnalysisType, ArrayType, BuiltinType, FunctionType, isUnknownType, LiteralType, NamedType, TupleType,
  typeToString, UNKNOWN_TYPE
} from "compiler/analysis/types";
import { type ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import {
  type ArrayComprehension, ArrayHole, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression,
  BigIntLiteral, BinaryExpression, type BindingName, BlockStatement, BooleanLiteral, CallExpression,
  ChainExpression, CharacterLiteral, ClassExpression, ClassMethodMember, ClassStatement, CommaExpression,
  compoundAssignmentBinaryOperator, ConditionalExpression, DoWhileStatement, EnumStatement, ExportStatement,
  Expr, ExprStatement, FloatLiteral, ForStatement, FunctionExpression, FunctionParameter, FunctionStatement,
  Identifier, IfStatement, ImportStatement, InterfaceMethodMember, InterfaceStatement, IntLiteral,
  isOptionalChain, JsxElement, JsxFragment, LabeledStatement, LongLiteral, MemberExpression, NamedArgument,
  NamespaceStatement, NewExpression, type Node, NodeKind, NonNullExpression, ObjectLiteral, ObjectProperty,
  ObjectSpreadProperty, OverloadableOperator, Program, PropertyReferenceExpression, RangeExpression,
  RegExpLiteral, ReturnStatement, SatisfiesExpression, SpreadExpression, Statement, StringLiteral,
  SwitchStatement, ThrowStatement, TryStatement, UnaryExpression, UpdateExpression, VarDeclarator, VarStatement,
  WhileStatement, WithStatement
} from "compiler/syntax/ast";
import {
  extensionPropertyRuntimeName, extensionPropertySetterRuntimeName, operatorRuntimeName, overloadName,
  runtimeName, sanitizeManglePart
} from "compiler/syntax/operator";
import { someInFunction, unusedIdentifierName, unwrapExportedDeclaration, walkAst } from "compiler/syntax/traversal";

type Assoc = "left" | "right";

interface RuntimeOverloadInfo {
  typeParameters?: string[];
  emittedName: string;
  parameterTypes: string[];
  hasBody: boolean;
  rest?: boolean;
}

interface RuntimeOperatorInfo extends RuntimeOverloadInfo {
  operator: OverloadableOperator;
  // Extension operators (declared as `fun Receiver.operator+`) are emitted as
  // standalone receiver-mangled functions and called as `name(left, right)`,
  // while class operators stay prototype methods called as `left.name(right)`.
  extension: boolean;
}

interface RuntimeExtensionMethodInfo extends RuntimeOverloadInfo {
  name: string;
  universal?: boolean;
}

// Configurable factories used to lower embedded XML/JSX. They default to the
// classic React runtime but can be overridden per emission (e.g. `h` /
// `Fragment` for Preact, or a custom `jsx`/`jsxFragmentFactory`).
export const DEFAULT_JSX_FACTORY = "React.createElement";

export const DEFAULT_JSX_FRAGMENT_FACTORY = "React.Fragment";

export interface Emitter extends EmitProgramRuntimeContext {
  extensionThis: boolean;
  extensionReceiverTypeName: string | null;
  lambdaReceiverExpression: string | null;
  lambdaReceiverLabels: ReadonlyMap<string, string>;
  variableDelegates: Map<string, RuntimeVariableDelegateInfo>;
  implicitReceiverIdentifiers: ReadonlySet<Node>;
  staticImplicitReceiverIdentifiers: ReadonlyMap<Node, string>;
  implicitReceiverExtensionIdentifiers: ReadonlyMap<Node, string>;
  receiverLambdas: ReadonlyMap<Node, ReceiverLambdaInfo>;
  expressionTypes: ReadonlyMap<Node, AnalysisType> | undefined;
  /**
   * Expressions flagged by the analyzer as receiving an implicit `await`
   * because they evaluate to a Promise inside a `sync` function body.
   * Auto-await placement (including which positions opt out) is decided
   * entirely by the analyzer; the emitter just inserts `await` for the
   * flagged nodes.
   */
  autoAwaitExpressions: ReadonlySet<Node>;
  asyncForStatements: ReadonlySet<Node>;

  generatedSymbolCounter: number;
  decorators: DecoratorOptions & { root?: Program; helper?: string; emitted?: boolean };
  optionalAssignmentTemps?: string[] | undefined;
  pipeTopic?: string | undefined;
}

const PREC_COMMA = 1;
export const PREC_ASSIGNMENT = 2;
const PREC_CONDITIONAL = 3;
const PREC_LOGICAL_OR = 4;
const PREC_LOGICAL_AND = 5;
const PREC_BITWISE_OR = 6;
const PREC_BITWISE_XOR = 7;
const PREC_BITWISE_AND = 8;
const PREC_EQUALITY = 9;
const PREC_RELATIONAL = 10;
const PREC_SHIFT = 11;
const PREC_ADDITIVE = 12;
const PREC_MULTIPLICATIVE = 13;
const PREC_EXPONENT = 14;
const PREC_UNARY = 15;
const PREC_UPDATE = 16;
export const PREC_MEMBER = 17;
const PREC_PRIMARY = 18;

export interface EmitOptions extends DecoratorOptions {
  extensionBindings?: ModuleExtensionBindings | undefined;
  importedSymbols?: ReadonlyMap<string, ImportedSymbolResolution>;
  /** Source language semantics for constructs that differ between Vexa and TS/JS. */
  sourceLanguage?: "vexa" | "typescript";
  /** Callee used for elements, e.g. `React.createElement` (default) or `h`. */
  jsxFactory?: string;
  /** Expression used for fragments, e.g. `React.Fragment` (default) or `Fragment`. */
  jsxFragmentFactory?: string;
  /** Module output format for top-level import/export statements. */
  moduleFormat?: "esm" | "commonjs";
  /**
   * When true, rewrite source-language extensions in import/export paths to .js
   * so the emitted file can be run directly (e.g. vexa build single-file output).
   * Leave false when bundling, where local imports are stripped anyway.
   */
  rewriteImportExtensions?: boolean;
  allowUnresolvedExtensionProperties?: boolean;
}

export function asyncEmitPrefix(asyncValue?: boolean, syncValue?: boolean): string {
  return asyncValue === true || syncValue === true ? "async " : "";
}

function isAutoAwaited(e: Emitter, expression: Expr): boolean {
  return e.autoAwaitExpressions.has(expression as unknown as Node);
}

function runtimeOperand(expr: Expr): Expr {
  while (expr instanceof AsExpression || expr instanceof SatisfiesExpression || expr instanceof NonNullExpression) {
    expr = expr.expression;
  }
  return expr;
}

// ECMAScript forbids mixing ?? with && or || without explicit groups,
// even when ordinary precedence would produce the desired tree.
function mixesNullish(operator: string, child: Expr): boolean {
  if (!(child instanceof BinaryExpression)) return false;
  return operator === "??"
    ? child.operator === "||" || child.operator === "&&"
    : operator === "||" && child.operator === "??";
}

function binaryPrecedence(operator: BinaryExpression["operator"]): number {
  switch (operator) {
    case "|>":
      return PREC_MEMBER;
    case "??":
    case "||":
      return PREC_LOGICAL_OR;
    case "&&":
      return PREC_LOGICAL_AND;
    case "|":
      return PREC_BITWISE_OR;
    case "^":
      return PREC_BITWISE_XOR;
    case "&":
      return PREC_BITWISE_AND;
    case "==":
    case "!=":
    case "===":
    case "!==":
      return PREC_EQUALITY;
    case "<":
    case ">":
    case "<=":
    case ">=":
    case "in":
    case "is":
    case "instanceof":
      return PREC_RELATIONAL;
    case "<<":
    case ">>":
    case ">>>":
      return PREC_SHIFT;
    case "+":
    case "-":
      return PREC_ADDITIVE;
    case "*":
    case "/":
    case "\\":
    case "%":
      return PREC_MULTIPLICATIVE;
    case "**":
      return PREC_EXPONENT;
    default:
      return PREC_ASSIGNMENT;
  }
}

function expressionPrecedence(expression: Expr): number {
  switch (expression.kind) {
    case NodeKind.CommaExpression:
      return PREC_COMMA;
    case NodeKind.ChainExpression:
      return PREC_ASSIGNMENT;
    case NodeKind.AssignmentExpression:
      return PREC_ASSIGNMENT;
    case NodeKind.AsExpression:
    case NodeKind.SatisfiesExpression:
      return PREC_RELATIONAL;
    case NodeKind.NonNullExpression:
      return PREC_UPDATE;
    case NodeKind.ConditionalExpression:
      return PREC_CONDITIONAL;
    case NodeKind.BinaryExpression:
      return binaryPrecedence((expression as BinaryExpression).operator);
    case NodeKind.UnaryExpression:
      return PREC_UNARY;
    case NodeKind.UpdateExpression:
      return (expression as UpdateExpression).prefix ? PREC_UNARY : PREC_UPDATE;
    case NodeKind.MemberExpression:
    case NodeKind.PropertyReferenceExpression:
    case NodeKind.CallExpression:
    case NodeKind.NewExpression:
    case NodeKind.RangeExpression:
      return PREC_MEMBER;
    case NodeKind.ArrowFunctionExpression:
    case NodeKind.FunctionExpression:
      return PREC_ASSIGNMENT;
    default:
      return PREC_PRIMARY;
  }
}

function wrap(text: string, shouldWrap: boolean): string {
  return shouldWrap ? `(${text})` : text;
}

function parameterTypeName(parameter: FunctionParameter): string {
  return parameter.typeAnnotation?.name ?? "unknown";
}

function visibleParameterTypeNames(parameters: FunctionParameter[]): string[] {
  const names: string[] = [];
  for (const parameter of parameters) {
    if (parameter.thisParameter !== true) names.push(parameterTypeName(parameter));
  }
  return names;
}

export function overloadedFunctionNameFromParameterTypes(name: string, parameterTypes: readonly string[]): string {
  const suffix = parameterTypes.map((parameterType) => sanitizeManglePart(parameterType)).join("$$") || "void";
  return `${name}$$${suffix}`;
}

function typeMangleName(type: AnalysisType | undefined): string | null {
  if (!type) {
    return null;
  }
  if (type instanceof LiteralType) {
    return type.base === "number" && Number.isInteger(type.value) ? "int" : type.base;
  }
  if (type instanceof BuiltinType) {
    return type.name === "number" ? "int" : type.name;
  }
  if (type instanceof NamedType) {
    return type.name;
  }
  return sanitizeManglePart(typeToString(type));
}

function receiverTypeMatches(
  receiverType: string,
  expressionType: AnalysisType | undefined,
  options: { allowUntyped?: boolean } = {}
): boolean {
  if (!expressionType) {
    return options.allowUntyped === true;
  }
  if (receiverType === "Array" && (expressionType instanceof ArrayType || expressionType instanceof TupleType)) {
    return true;
  }
  const actualType = typeMangleName(expressionType);
  return actualType === receiverType || receiverType === "number" && actualType === "int";
}

function restRuntimeParameterTypeName(parameterType: string): string {
  const trimmed = parameterType.trim();
  if (trimmed.endsWith("[]")) {
    return trimmed.slice(0, -2);
  }
  const arrayMatch = /^Array<(.+)>$/.exec(trimmed);
  return arrayMatch ? arrayMatch[1]!.trim() : parameterType;
}

function runtimeParameterTypeMatches(parameterType: string, argumentType: string | null): boolean {
  return !argumentType ||
    sanitizeManglePart(parameterType) === sanitizeManglePart(argumentType) ||
    parameterType === "number" && argumentType === "int";
}

function isOverloadMatch(overload: RuntimeOverloadInfo, argumentTypes: Array<string | null>): boolean {
  let restParameterType: string | undefined;
  if (overload.rest === true) {
    restParameterType = overload.parameterTypes[overload.parameterTypes.length - 1];
  }
  const fixedParameterTypes = restParameterType
    ? overload.parameterTypes.slice(0, -1)
    : overload.parameterTypes;
  if (argumentTypes.length < fixedParameterTypes.length) {
    return false;
  }
  if (!restParameterType && argumentTypes.length !== fixedParameterTypes.length) {
    return false;
  }
  if (!fixedParameterTypes.every((parameterType, index) => runtimeParameterTypeMatches(parameterType, argumentTypes[index] ?? null))) {
    return false;
  }
  if (!restParameterType) {
    return true;
  }
  const restElementType = restRuntimeParameterTypeName(restParameterType);
  return argumentTypes.slice(fixedParameterTypes.length).every((argumentType) =>
    runtimeParameterTypeMatches(restElementType, argumentType)
  );
}

function resolveOverloadedFunctionCall(e: Emitter, call: CallExpression): string | null {
  if (!(call.callee instanceof Identifier)) {
    return null;
  }
  const name = (call.callee as Identifier).name;
  const overloads = e.overloads.get(name);
  if (!overloads || overloads.length <= 1) {
    return null;
  }
  const argumentTypes = call.args.map((argument) => typeMangleName(e.expressionTypes?.get(argument as unknown as Node)));
  const explicit = call.typeArguments ?? [];
  // Transpile-only also needs the explicit substitutions to select the
  // correct implementation. Its emitted name still uses the original types.
  const candidates = explicit.length
    ? overloads.filter(candidate => (candidate.typeParameters?.length ?? 0) >= explicit.length)
      .map(candidate => ({
        ...candidate,
        parameterTypes: candidate.parameterTypes.map(name => {
          const index = candidate.typeParameters?.indexOf(name) ?? -1;
          return explicit[index]?.name ?? name;
        })
      }))
    : overloads;
  const match = candidates.find(candidate => candidate.hasBody && isOverloadMatch(candidate, argumentTypes))
    ?? candidates.find(candidate => candidate.hasBody && candidate.parameterTypes.length === call.args.length);
  if (!match) return null;
  return match.emittedName;
}

export function resolveOperatorMethodForArguments(
  e: Emitter,
  receiver: Expr,
  operator: OverloadableOperator,
  argumentExpressions: readonly Expr[]
): RuntimeOperatorInfo | null {
  const leftType = e.expressionTypes?.get(receiver as unknown as Node);
  if (!(leftType instanceof NamedType)) {
    return null;
  }
  const operators = e.operators.get(leftType.name)?.filter((candidate) => candidate.operator === operator);
  if (!operators || operators.length === 0) {
    return null;
  }
  const argumentTypes = argumentExpressions.map((argument) => typeMangleName(e.expressionTypes?.get(argument as unknown as Node)));
  let fallback: RuntimeOperatorInfo | null = null;
  for (const candidate of operators) {
    if (!runtimeOperatorHasBody(candidate)) continue;
    if (fallback === null) fallback = candidate;
    if (isOverloadMatch(candidate, argumentTypes)) return candidate;
  }
  return fallback;
}

function runtimeOperatorHasBody(candidate: RuntimeOperatorInfo): boolean {
  return candidate.hasBody;
}

function runtimeExtensionMethodHasBody(candidate: RuntimeExtensionMethodInfo): boolean {
  return candidate.hasBody;
}

function runtimeExtensionMethodName(candidate: RuntimeExtensionMethodInfo): string {
  return candidate.emittedName;
}

function resolveOperatorMethod(e: Emitter, binary: BinaryExpression): RuntimeOperatorInfo | null {
  return resolveOperatorMethodForArguments(e, binary.left, binary.operator, [binary.right]);
}

export function operatorCallText(method: RuntimeOperatorInfo, leftText: string, rightText: string): string {
  return method.extension
    ? `${method.emittedName}(${leftText}, ${rightText})`
    : `${leftText}.${method.emittedName}(${rightText})`;
}

const DERIVABLE_COMPARISON_OPERATORS = new Set<string>([
  "<", "<=", ">", ">=", "==", "!="
]);

/**
 * Synthesizes a comparison from a more fundamental overloaded operator when the
 * specific comparison has no overload of its own:
 *  - any of `< <= > >= == !=` is derived from `operator<=>` as `(a <=> b) OP 0`;
 *  - `!=` is also derived from `operator==` as `!(a == b)`.
 * Returns null when no such overload exists (e.g. primitive operands), leaving
 * JavaScript emission in place.
 */
function resolveDerivedComparison(
  e: Emitter,
  binary: BinaryExpression,
  leftText: string,
  rightText: string
): string | null {
  if (!DERIVABLE_COMPARISON_OPERATORS.has(binary.operator)) {
    return null;
  }
  const spaceship = resolveOperatorMethodForArguments(e, binary.left, "<=>", [binary.right]);
  if (spaceship) {
    return `(${operatorCallText(spaceship, leftText, rightText)} ${binary.operator} 0)`;
  }
  if (binary.operator === "!=") {
    const equals = resolveOperatorMethodForArguments(e, binary.left, "==", [binary.right]);
    if (equals) {
      return `!(${operatorCallText(equals, leftText, rightText)})`;
    }
  }
  return null;
}

function resolveUnaryOperatorMethod(e: Emitter, unary: UnaryExpression): RuntimeOperatorInfo | null {
  if (unary.operator !== "+" && unary.operator !== "-") {
    return null;
  }
  const argumentType = e.expressionTypes?.get(unary.argument as unknown as Node);
  if (!(argumentType instanceof NamedType)) {
    return null;
  }
  const operators = e.operators.get(argumentType.name)?.filter((candidate) =>
    candidate.operator === unary.operator && candidate.parameterTypes.length === 0
  );
  if (!operators || operators.length === 0) {
    return null;
  }
  for (const candidate of operators) {
    if (runtimeOperatorHasBody(candidate)) return candidate;
  }
  return null;
}

function extensionReceiverTypeName(type: AnalysisType | undefined): string | null {
  if (type instanceof NamedType) {
    return type.name;
  }
  if (type instanceof BuiltinType) {
    return type.name === "int" ? "number" : type.name;
  }
  if (type instanceof ArrayType || type instanceof TupleType) {
    return "Array";
  }
  return null;
}

function universalExtensionMethods(e: Emitter): RuntimeExtensionMethodInfo[] {
  const methods: RuntimeExtensionMethodInfo[] = [];
  for (const candidates of e.extensionMethods.values()) {
    for (const candidate of candidates) {
      if (candidate.universal === true) methods.push(candidate);
    }
  }
  return methods;
}

function resolveExtensionMethodCall(e: Emitter, call: CallExpression): string | null {
  if (call.optional === true || !(call.callee instanceof MemberExpression)) {
    return null;
  }
  const member = call.callee as MemberExpression;
  if (member.computed || !(member.property instanceof Identifier)) {
    return null;
  }
  const objectType = e.expressionTypes?.get(member.object) ?? UNKNOWN_TYPE;
  const receiverType = extensionReceiverTypeName(
    member.optional || member.nonNullAsserted ? removeNullishFromType(objectType) : objectType
  );
  if (!receiverType) {
    return null;
  }
  const methodName = (member.property as Identifier).name;
  const resolvedReceiver = e.implicitReceiverExtensionIdentifiers.get(member.property);
  const methods = [
    ...(e.extensionMethods.get(resolvedReceiver ?? receiverType) ?? []),
    ...(resolvedReceiver
      ? universalExtensionMethods(e)
      : [])
  ].filter((candidate) => candidate.name === methodName);
  if (!methods || methods.length === 0) {
    if (!resolvedReceiver) return null;
    const argumentTypes = call.args.map((argument) => typeMangleName(e.expressionTypes?.get(argument as unknown as Node)));
    return resolveImportedExtensionMethodName(e, methodName, argumentTypes);
  }
  const argumentTypes = call.args.map((argument) => typeMangleName(e.expressionTypes?.get(argument as unknown as Node)));
  let available: RuntimeExtensionMethodInfo | null = null;
  for (const candidate of methods) {
    if (!runtimeExtensionMethodHasBody(candidate)) continue;
    if (available === null) available = candidate;
    if (isOverloadMatch(candidate, argumentTypes)) return runtimeExtensionMethodName(candidate);
  }
  if (available) return runtimeExtensionMethodName(available);
  return resolvedReceiver ? resolveImportedExtensionMethodName(e, methodName, argumentTypes) : null;
}

function importedExtensionMethodParameterTypes(methodName: string, emittedName: string): string[] | null {
  const parts = emittedName.split("$$");
  const methodIndex = parts.indexOf(methodName);
  if (methodIndex < 0) {
    return null;
  }
  const parameterTypes = parts.slice(methodIndex + 1);
  return parameterTypes.length === 1 && parameterTypes[0] === "void" ? [] : parameterTypes;
}

function isImportedExtensionMethodMatch(
  methodName: string,
  emittedName: string,
  argumentTypes: Array<string | null>
): boolean {
  const parameterTypes = importedExtensionMethodParameterTypes(methodName, emittedName);
  if (!parameterTypes || parameterTypes.length !== argumentTypes.length) {
    return false;
  }
  return parameterTypes.every((parameterType, index) => {
    const argumentType = argumentTypes[index];
    return !argumentType || parameterType === sanitizeManglePart(argumentType) || parameterType === "number" && argumentType === "int";
  });
}

function resolveImportedExtensionMethodName(e: Emitter, methodName: string, argumentTypes: Array<string | null>): string | null {
  const methods = e.importedExtensionRuntimeNames.get(methodName);
  if (!methods || methods.length === 0) {
    return null;
  }
  return methods.find((candidate) => isImportedExtensionMethodMatch(methodName, candidate, argumentTypes))
    ?? methods.find((candidate) =>
      importedExtensionMethodParameterTypes(methodName, candidate)?.length === argumentTypes.length
    )
    ?? methods[0]
    ?? null;
}

function isBuiltinTypeNamed(type: AnalysisType | undefined, name: string): boolean {
  return type instanceof BuiltinType && type.name === name;
}

function emitTypedIntegerBinary(e: Emitter, binary: BinaryExpression, leftText: string, rightText: string): string | null {
  const expressionType = e.expressionTypes?.get(binary as unknown as Node);
  const leftType = e.expressionTypes?.get(binary.left as unknown as Node);
  const rightType = e.expressionTypes?.get(binary.right as unknown as Node);

  if (
    !isBuiltinTypeNamed(expressionType, "int") ||
    !isBuiltinTypeNamed(leftType, "int") ||
    !isBuiltinTypeNamed(rightType, "int")
  ) {
    return null;
  }

  switch (binary.operator) {
    case "+":
    case "-":
    case "*":
    case "/":
      return intOperation(leftText, binary.operator, rightText);
    default:
      return null;
  }
}

function intOperation(left: string, operator: string, right: string): string {
  if (operator === "*") return `Math.imul(${left}, ${right})`;
  if (operator === "/") return `(${left} / ${right}) | 0`;
  return `${left} ${operator} ${right} | 0`;
}

function parameterBindingName(name: BindingName | undefined): string | null {
  return name instanceof Identifier ? (name as Identifier).name : null;
}

function functionParameterNames(parameters: FunctionParameter[]): string[] {
  return parameters
    .filter((parameter) => parameter.thisParameter !== true)
    .map((parameter) => parameterBindingName(parameter.name))
    .filter((name): name is string => name !== null);
}

export function implicitReceiver(e: Emitter): string {
  return e.lambdaReceiverExpression ?? (e.extensionThis ? "$this" : "this");
}

function emitIdentifier(e: Emitter, identifier: Identifier): string {
  if (identifier.name === "%" && e.pipeTopic) return e.pipeTopic;
  const delegate = e.variableDelegates.get(identifier.name);
  if (delegate) {
    return read(delegate);
  }
  if (identifier.name === "this") {
    const receiver = implicitReceiver(e);
    return identifier.receiverLabel ? e.lambdaReceiverLabels.get(identifier.receiverLabel) ?? receiver : receiver;
  }
  const staticClassName = e.staticImplicitReceiverIdentifiers.get(identifier);
  if (staticClassName) {
    return `${staticClassName}.${identifier.name}`;
  }
  if (e.implicitReceiverIdentifiers.has(identifier)) {
    return `${implicitReceiver(e)}.${identifier.name}`;
  }
  const extensionReceiver = e.implicitReceiverExtensionIdentifiers.get(identifier);
  if (extensionReceiver && e.extensionProperties.has(identifier.name)) {
    const receiver = implicitReceiver(e);
    return `${extensionPropertyRuntimeName(extensionReceiver, identifier.name)}(${receiver})`;
  }
  return annotatedName(e, identifier.name);
}

export function extensionPropertyReceiverType(e: Emitter, member: MemberExpression, properties: ReadonlyMap<string, string>): string | null {
  if (member.computed || !(member.property instanceof Identifier)) return null;
  const receiverType = properties.get(member.property.name);
  if (!receiverType) return null;
  // A property name can be shared by extensions on unrelated types.
  const resolved = e.implicitReceiverExtensionIdentifiers.get(member.property);
  if (resolved) return resolved;
  const type = e.expressionTypes?.get(member.object);
  const objectType = type && (member.optional || member.nonNullAsserted) ? removeNullishFromType(type) : type;
  return receiverTypeMatches(receiverType, objectType, { allowUntyped: true }) ? receiverType : null;
}

// A compound write reads through the original reference before evaluating its RHS.
function integerWrite(e: Emitter, target: Expr, operator: string | null, operand?: Expr, prefix = false): string | null {
  if (!operator || operator === "&&" || operator === "||" || operator === "??" || operator === ">>>") return null;
  const left = runtimeOperand(target);
  const intOperands = (operator === "+" || operator === "-" || operator === "/" || operator === "*") &&
    isBuiltinTypeNamed(e.expressionTypes?.get(left), "int") &&
    (!operand || isBuiltinTypeNamed(e.expressionTypes?.get(operand), "int"));
  if (!intOperands && !isLongExpression(e, left)) return null;

  const write = (target: string): string => {
    const value = operand ? emitListElement(e, operand) : (intOperands ? "1" : "1n");
    const right = !operand || operator === "*" && intOperands ? value : `(${value})`;
    const operation = (value: string): string => intOperands
      ? intOperation(value, operator, right)
      : `BigInt.asIntN(64, ${value} ${operator} ${right})`;
    if (operand) return `${target} = ${operation(target)}`;
    if (prefix) return `(${target} = ${operation(target)})`;
    const previous = nextOptionalAssignmentTemp(e);
    return `(${previous} = ${target}, ${target} = ${operation(previous)}, ${previous})`;
  };
  if (left instanceof Identifier) {
    const name = emitExpression(e, left);
    return !operand && !prefix ? withAssignmentTemps(e, () => write(name)) : write(name);
  }
  return left instanceof MemberExpression ? memberWrite(e, left, write) : null;
}

function memberWrite(e: Emitter, left: MemberExpression, write: (reference: string) => string): string {
  return withAssignmentTemps(e, () => {
    const isSuper = left.object instanceof Identifier && left.object.name === "super";
    const receiver = isSuper ? "super" : nextOptionalAssignmentTemp(e);
    const init = isSuper ? "" : `${receiver} = ${emitListElement(e, left.object)}, `;
    if (!left.computed && left.property instanceof Identifier) {
      return `(${init}${write(receiver + "." + left.property.name)})`;
    }
    const key = nextOptionalAssignmentTemp(e);
    return `(${init}${key} = ${emitListElement(e, left.property)}, ${write(receiver + "[" + key + "]")})`;
  });
}

function computedMemberIndexArguments(member: MemberExpression): Expr[] {
  return member.property instanceof CommaExpression
    ? (member.property as CommaExpression).expressions
    : [member.property];
}

function emitIndexOperatorAssignment(e: Emitter, assignment: AssignmentExpression): string | null {
  if (assignment.operator !== "=" || !(assignment.left instanceof MemberExpression)) {
    return null;
  }
  const member = assignment.left as MemberExpression;
  if (!member.computed || member.optional === true) {
    return null;
  }
  const indexArguments = computedMemberIndexArguments(member);
  const operatorMethod = resolveOperatorMethodForArguments(e, member.object, "[]=", [assignment.right, ...indexArguments]);
  if (!operatorMethod) {
    return null;
  }
  const objectText = emitExpression(e, member.object, PREC_MEMBER, "left");
  const valueText = emitExpression(e, assignment.right, PREC_ASSIGNMENT, "right");
  const argumentTexts = [valueText, ...indexArguments.map((argument) => emitExpression(e, argument, PREC_ASSIGNMENT, "right"))];
  return operatorMethod.extension
    ? `${operatorMethod.emittedName}(${objectText}, ${argumentTexts.join(", ")})`
    : `${objectText}.${operatorMethod.emittedName}(${argumentTexts.join(", ")})`;
}

function emitOverloadedCompoundAssignment(e: Emitter, assignment: AssignmentExpression): string | null {
  if (isOptionalChain(assignment.left)) {
    return null;
  }
  const operator = compoundAssignmentBinaryOperator(assignment.operator);
  if (!operator) {
    return null;
  }
  const operatorMethod = resolveOperatorMethodForArguments(e, assignment.left, operator, [assignment.right]);
  if (!operatorMethod) {
    return null;
  }

  const write = (target: string): string =>
    `${target} = ${operatorCallText(operatorMethod, target, emitListElement(e, assignment.right))}`;
  const left = runtimeOperand(assignment.left);
  if (left instanceof MemberExpression && (left.computed || !(left.object instanceof Identifier))) {
    return memberWrite(e, left, write);
  }
  return write(emitExpression(e, assignment.left, PREC_ASSIGNMENT, "left"));
}

function isConstructableCallee(e: Emitter, expression: Expr): boolean {
  if (expression instanceof Identifier) {
    const name = (expression as Identifier).name;
    return e.classNames.has(name) || e.constructableOnlyNames.has(name);
  }

  if (!(expression instanceof MemberExpression)) {
    return false;
  }

  const member = expression as MemberExpression;
  if (
    member.computed ||
    member.optional === true ||
    !(member.object instanceof Identifier) ||
    !(member.property instanceof Identifier)
  ) {
    return false;
  }

  const receiverName = (member.object as Identifier).name;
  const memberName = (member.property as Identifier).name;
  return e.moduleObjectNames.has(receiverName)
    && (e.classNames.has(memberName) || e.constructableOnlyNames.has(memberName));
}

export function eraseTypeArguments(typeName: string): string {
  const ltIndex = typeName.indexOf("<");
  if (ltIndex < 0) {
    return typeName;
  }
  return typeName.slice(0, ltIndex).trim();
}

function isLongExpression(e: Emitter, expression: Expr): boolean {
  const type = e.expressionTypes?.get(expression as unknown as Node);
  return type instanceof BuiltinType && type.name === "long";
}

function wrapLongExpressionIfNeeded(e: Emitter, expression: Expr, text: string): string {
  if (!isLongExpression(e, expression)) {
    return text;
  }
  return `BigInt.asIntN(64, ${text})`;
}

export function emitControlInitializer(e: Emitter, expression: Expr): string {
  return `(() => ${scopedBlock(e, lowerControlInitializer(expression))})()`;
}

export function emitListElement(e: Emitter, expression: Expr): string {
  if (expression instanceof ArrayHole) {
    return "";
  }
  if (expression instanceof NamedArgument) {
    return emitListElement(e, (expression as NamedArgument).value);
  }
  const text = emitExpression(e, expression);
  return runtimeOperand(expression) instanceof CommaExpression ? `(${text})` : text;
}

function replaceChainReceiver(expression: Expr, receiver: Expr, replacement: Identifier): Expr {
  if (expression === receiver) {
    return replacement as Expr;
  }
  switch (expression.kind) {
    case NodeKind.MemberExpression: {
      const member = expression as MemberExpression;
      return new MemberExpression(
        replaceChainReceiver(member.object, receiver, replacement),
        replaceChainReceiver(member.property, receiver, replacement),
        member.computed,
        member.optional,
        member.nonNullAsserted
      );
    }
    case NodeKind.CallExpression: {
      const call = expression as CallExpression;
      const rewritten = new CallExpression(
        replaceChainReceiver(call.callee, receiver, replacement),
        call.args.map((argument) => replaceChainReceiver(argument, receiver, replacement)),
        call.typeArguments,
        call.optional,
        call.templateParts
      );
      if (call.receiverBlockShorthand) {
        rewritten.receiverBlockShorthand = true;
      }
      return rewritten;
    }
    case NodeKind.AssignmentExpression: {
      const assignment = expression as AssignmentExpression;
      return new AssignmentExpression(
        assignment.operator,
        replaceChainReceiver(assignment.left, receiver, replacement),
        replaceChainReceiver(assignment.right, receiver, replacement)
      );
    }
    default:
      return expression;
  }
}

function emitChainOperation(e: Emitter, operation: Expr, receiver: Expr, replacement: Identifier): string {
  if (operation instanceof CallExpression) {
    const call = operation as CallExpression;
    if (call.callee instanceof MemberExpression) {
      const member = call.callee as MemberExpression;
      if (member.object === receiver) {
        const extensionMethodName = resolveExtensionMethodCall(e, call);
        if (extensionMethodName) {
          return extensionCall(e,
            extensionMethodName,
            emitExpression(e, replacement as Expr, PREC_MEMBER, "left"),
            callArguments(e, call.callee, call.args),
            member.optional === true
          );
        }
      }
    }
  }
  return emitExpression(e, replaceChainReceiver(operation, receiver, replacement));
}

function extensionCall(
  e: Emitter,
  methodName: string,
  receiverText: string,
  argumentTexts: string[],
  optional: boolean
): string {
  const invoke = (receiver: string): string => `${methodName}(${[receiver, ...argumentTexts].join(", ")})`;
  if (!optional) return invoke(receiverText);
  return withAssignmentTemps(e, () => {
    const receiver = nextOptionalAssignmentTemp(e);
    return `(${receiver} = ${receiverText}, ${receiver} == null ? undefined : ${invoke(receiver)})`;
  });
}

function pipeline(e: Emitter, pipe: BinaryExpression): string {
  const input = emitExpression(e, pipe.left, PREC_ASSIGNMENT);
  const outer = e.pipeTopic;
  // Keep suspension points in their original function. Otherwise a parameter
  // gives closures a fresh, immutable topic for every evaluation.
  const suspends = someInFunction(pipe.right, node =>
    node instanceof UnaryExpression && (node.operator === "await" || node.operator === "yield" || node.operator === "yield*")
    || e.autoAwaitExpressions.has(node)
  );
  const root = suspends ? e.decorators.root ?? pipe : pipe.right;
  const topic = unusedIdentifierName(root, nextGeneratedSymbol(e, "$$topic"));
  if (suspends) e.optionalAssignmentTemps?.push(topic);
  e.pipeTopic = topic;
  try {
    const body = emitExpression(e, pipe.right);
    return suspends ? `(${topic} = ${input}, ${body})` : `((${topic}) => (${body}))(${input})`;
  } finally {
    e.pipeTopic = outer;
  }
}

function emitChainExpression(e: Emitter, chain: ChainExpression): string {
  const tempName = nextGeneratedSymbol(e, "$$chain");
  const tempIdentifier = new Identifier(tempName);
  const receiverText = emitExpression(e, chain.receiver, PREC_ASSIGNMENT, "right");
  const receiverType = e.expressionTypes?.get(chain.receiver as unknown as Node);
  if (e.expressionTypes && receiverType) {
    e = {
      ...e,
      expressionTypes: new Map(e.expressionTypes).set(tempIdentifier as unknown as Node, receiverType)
    };
  }
  const operations = chain.operations
    .map((operation) => `${emitChainOperation(e, operation, chain.receiver, tempIdentifier)};`)
    .join(" ");
  return `((${tempName}) => { ${operations} return ${tempName}; })(${receiverText})`;
}

export function emitObjectPropertyKey(e: Emitter, key: Expr, computed?: boolean): string {
  if (computed) return `[${emitListElement(e, key)}]`;
  if (key instanceof Identifier) return key.name;
  if (key instanceof StringLiteral) return JSON.stringify(key.value);
  return emitExpression(e, key);
}

export function emitExpression(e: Emitter, expression: Expr, parentPrecedence: number = 0, side: "left" | "right" = "left", discarded = false): string {
  let currentPrecedence = expressionPrecedence(expression);

  const emitSelf = (): string => {
    switch (expression.kind) {
      case NodeKind.IntLiteral:
        return String((expression as IntLiteral).value);
      case NodeKind.CharacterLiteral:
        return String((expression as CharacterLiteral).value);
      case NodeKind.FloatLiteral:
        return String((expression as FloatLiteral).value);
      case NodeKind.BigIntLiteral:
        return `${(expression as BigIntLiteral).value}n`;
      case NodeKind.LongLiteral:
        return `${(expression as LongLiteral).value}n`;
      case NodeKind.StringLiteral:
        return JSON.stringify((expression as StringLiteral).value);
      case NodeKind.RegExpLiteral: {
        const regexp = expression as RegExpLiteral;
        return `/${regexp.pattern}/${regexp.flags}`;
      }
      case NodeKind.BooleanLiteral:
        return (expression as BooleanLiteral).value ? "true" : "false";
      case NodeKind.NullLiteral:
        return "null";
      case NodeKind.UndefinedLiteral:
        return "undefined";
      case NodeKind.MissingExpression:
        return "undefined";
      case NodeKind.Identifier:
        return emitIdentifier(e, expression as Identifier);
      case NodeKind.PropertyReferenceExpression:
        return emitPropertyReferenceExpression(e, expression as PropertyReferenceExpression);
      case NodeKind.CommaExpression: {
        const comma = expression as CommaExpression;
        return comma.expressions.map((child) => emitExpression(e, child, PREC_ASSIGNMENT)).join(", ");
      }
      case NodeKind.BinaryExpression: {
        const binary = expression as BinaryExpression;
        if (binary.operator === "|>") return pipeline(e, binary);
        const precedence = binaryPrecedence(binary.operator);
        const assoc: Assoc = binary.operator === "**" ? "right" : "left";

        const left = runtimeOperand(binary.left);
        const right = runtimeOperand(binary.right);
        const leftChildNeedsWrap = mixesNullish(binary.operator, left) ||
          (assoc === "right" && (left instanceof UnaryExpression ||
            left instanceof BinaryExpression && binaryPrecedence(left.operator) === precedence));
        const rightChildNeedsWrap = mixesNullish(binary.operator, right) ||
          (assoc === "left" && right instanceof BinaryExpression && binaryPrecedence(right.operator) === precedence);

        const leftText = wrap(emitExpression(e, binary.left, precedence, "left"), leftChildNeedsWrap);
        const rightText = wrap(emitExpression(e, binary.right, precedence, "right"), rightChildNeedsWrap);
        const operatorMethod = resolveOperatorMethod(e, binary);
        if (operatorMethod) {
          return operatorCallText(operatorMethod, leftText, rightText);
        }
        // A type with only `operator<=>` (or only `operator==`) still gets the
        // derived comparisons, so `a < b`, `a == b`, `a != b`, ... work without
        // declaring each operator.
        const derivedComparison = resolveDerivedComparison(e, binary, leftText, rightText);
        if (derivedComparison) {
          return derivedComparison;
        }
        const typedIntegerBinary = emitTypedIntegerBinary(e, binary, leftText, rightText);
        if (typedIntegerBinary) {
          currentPrecedence = binary.operator === "*" ? PREC_MEMBER : PREC_BITWISE_OR;
          return typedIntegerBinary;
        }
        if (binary.operator === "\\") {
          currentPrecedence = PREC_BITWISE_OR;
          return `(${leftText} / ${rightText}) | 0`;
        }
        // The three-way comparison (spaceship) operator has no native JS form.
        // Emit a self-contained arrow IIFE so each operand is evaluated once and
        // the result is -1 / 0 / 1 (works for numbers and strings).
        if (binary.operator === "<=>") {
          return `(($l, $r) => $l < $r ? -1 : $l > $r ? 1 : 0)(${leftText}, ${rightText})`;
        }
        if (binary.operator === "is" && isStructuralMatcherPattern(binary.right)) {
          return capturedPatternTest(e, binary.right, leftText);
        }
        const emittedOperator = binary.operator === "is" ? "instanceof" : binary.operator;
        const binaryText = `${leftText} ${emittedOperator} ${rightText}`;
        if (isLongExpression(e, expression)) currentPrecedence = PREC_MEMBER;
        return wrapLongExpressionIfNeeded(e, expression, binaryText);
      }
      case NodeKind.RangeExpression: {
        const range = expression as RangeExpression;
        const cmp = range.exclusive ? "<" : "<=";
        return `(function*(s, e) { for (let n = s; n ${cmp} e; n++) yield n })(${emitListElement(e, range.start)}, ${emitListElement(e, range.end)})`;
      }
      case NodeKind.ChainExpression:
        return emitChainExpression(e, expression as ChainExpression);
      case NodeKind.AssignmentExpression: {
        const assignment = expression as AssignmentExpression;
        const delegateAssignment = emitVariableDelegateAssignment(e, assignment);
        if (delegateAssignment) {
          return delegateAssignment;
        }
        const extensionPropertyAssignment = extensionPropertyWrite(e, assignment, discarded);
        if (extensionPropertyAssignment) {
          return extensionPropertyAssignment;
        }
        const indexOperatorAssignment = emitIndexOperatorAssignment(e, assignment);
        if (indexOperatorAssignment) {
          return indexOperatorAssignment;
        }
        const overloadedCompoundAssignment = emitOverloadedCompoundAssignment(e, assignment);
        if (overloadedCompoundAssignment) {
          return overloadedCompoundAssignment;
        }
        const optionalWrite = optionalAssignment(e, assignment);
        if (optionalWrite) {
          return optionalWrite;
        }
        const integerAssignment = integerWrite(e, assignment.left, compoundAssignmentBinaryOperator(assignment.operator), assignment.right);
        if (integerAssignment) return integerAssignment;
        const leftText = emitExpression(e, assignment.left, PREC_ASSIGNMENT, "left");
        const rightText = emitExpression(e, assignment.right, PREC_ASSIGNMENT, "right");
        return `${leftText} ${assignment.operator} ${rightText}`;
      }
      case NodeKind.AsExpression:
        return emitExpression(e, (expression as AsExpression).expression, parentPrecedence, side);
      case NodeKind.SatisfiesExpression:
        return emitExpression(e, (expression as SatisfiesExpression).expression, parentPrecedence, side);
      case NodeKind.NonNullExpression:
        return emitExpression(e, (expression as NonNullExpression).expression, parentPrecedence, side);
      case NodeKind.ConditionalExpression: {
        const conditional = expression as ConditionalExpression;
        const test = emitExpression(e, conditional.test, PREC_CONDITIONAL + 1, "left");
        const consequent = emitExpression(e, conditional.consequent, PREC_ASSIGNMENT, "right");
        const alternate = emitExpression(e, conditional.alternate, PREC_ASSIGNMENT, "right");
        return `${test} ? ${consequent} : ${alternate}`;
      }
      case NodeKind.MemberExpression: {
        const member = expression as MemberExpression;
        const emittedObject = emitExpression(e, member.object, PREC_MEMBER, "left");
        const objectText = member.object instanceof IntLiteral || member.object instanceof FloatLiteral || member.object instanceof CharacterLiteral
          ? `(${emittedObject})`
          : emittedObject;
        if (!member.computed && member.property instanceof Identifier) {
          const propertyName = (member.property as Identifier).name;
          const receiverType = extensionPropertyReceiverType(e, member, e.extensionProperties);
          if (receiverType) {
            return extensionCall(e, extensionPropertyRuntimeName(receiverType, propertyName), emittedObject, [], member.optional === true);
          }
          // Member property names are not affected by `@JsName`; emit them as-is
          // rather than routing through identifier renaming.
          const access = member.optional ? "?." : ".";
          return `${objectText}${access}${propertyName}`;
        }
        if (member.computed) {
          const enumComputed = enumLookup(e, member, objectText);
          if (enumComputed) {
            return enumComputed;
          }
          if (member.optional !== true) {
            const indexArguments = computedMemberIndexArguments(member);
            const operatorMethod = resolveOperatorMethodForArguments(e, member.object, "[]", indexArguments);
            if (operatorMethod) {
              const argumentTexts = indexArguments.map((argument) => emitExpression(e, argument, PREC_ASSIGNMENT, "right"));
              return operatorMethod.extension
                ? `${operatorMethod.emittedName}(${objectText}, ${argumentTexts.join(", ")})`
                : `${objectText}.${operatorMethod.emittedName}(${argumentTexts.join(", ")})`;
            }
          }
          return member.optional
            ? `${objectText}?.[${emitExpression(e, member.property)}]`
            : `${objectText}[${emitExpression(e, member.property)}]`;
        }
        const access = member.optional ? "?." : ".";
        return `${objectText}${access}${emitExpression(e, member.property, PREC_MEMBER, "right")}`;
      }
      case NodeKind.CallExpression: {
        const call = expression as CallExpression;
        if (call.templateParts) {
          let template = emitExpression(e, call.callee, PREC_MEMBER) + "`";
          for (let index = 0; index < call.templateParts.length; index += 1) {
            if (index > 0) {
              template += "${" + emitExpression(e, call.args[index - 1]!) + "}";
            }
            template += call.templateParts[index]!;
          }
          return template + "`";
        }
        if (call.callee instanceof Identifier && (call.callee as Identifier).name === "int" && call.args.length === 1) {
          return `(${emitExpression(e, call.args[0]!, PREC_ASSIGNMENT)} | 0)`;
        }
        if (call.callee instanceof Identifier && call.args.length === 0) {
          const intrinsicName = (call.callee as Identifier).name;
          const intrinsic = hostIntrinsics.get(intrinsicName);
          if (intrinsic) return intrinsic;
        }
        if (
          call.receiverBlockShorthand === true &&
          call.args[0] instanceof ArrowFunctionExpression
        ) {
          const receiver = call.callee;
          const receiverText = emitExpression(e, receiver, PREC_ASSIGNMENT, "right");
          const blockText = emitExpression(e, call.args[0]!, PREC_ASSIGNMENT, "right");
          if (call.optional === true) {
            return `(($$receiver_block) => $$receiver_block == null ? undefined : (($$receiver_block_value) => { (${blockText})($$receiver_block_value); return $$receiver_block_value; })($$receiver_block))(${receiverText})`;
          }
          return `(($$receiver_block) => { (${blockText})($$receiver_block); return $$receiver_block; })(${receiverText})`;
        }
        const javaScriptImplementation = inlineCall(e, call);
        if (javaScriptImplementation) {
          return javaScriptImplementation;
        }
        const extensionMethodName = resolveExtensionMethodCall(e, call);
        if (extensionMethodName) {
          const member = call.callee as MemberExpression;
          const receiverText = emitExpression(e, member.object, PREC_MEMBER, "left");
          return extensionCall(e,
            extensionMethodName,
            receiverText,
            callArguments(e, call.callee, call.args),
            member.optional === true
          );
        }
        if (
          !call.optional &&
          call.callee instanceof Identifier &&
          e.extensionReceiverTypeName &&
          e.implicitReceiverExtensionIdentifiers.has(call.callee as Node)
        ) {
          const methodName = (call.callee as Identifier).name;
          const resolvedReceiverType = e.implicitReceiverExtensionIdentifiers.get(call.callee as Node)!;
          const receiverMethods = [
            ...(e.extensionMethods.get(resolvedReceiverType) ?? []),
            ...universalExtensionMethods(e)
          ];
          const candidates = receiverMethods?.filter((m) => m.name === methodName);
          if (candidates && candidates.length > 0) {
            const argumentTypes = call.args.map((arg) =>
              typeMangleName(e.expressionTypes?.get(arg as unknown as Node))
            );
            let available: RuntimeExtensionMethodInfo | null = null;
            for (const candidate of candidates) {
              if (!runtimeExtensionMethodHasBody(candidate)) continue;
              if (available === null) available = candidate;
              if (isOverloadMatch(candidate, argumentTypes)) {
                available = candidate;
                break;
              }
            }
            const resolvedName: string | undefined = available ? runtimeExtensionMethodName(available) : undefined;
            if (resolvedName) {
              const thisReceiver = implicitReceiver(e);
              const argumentsText = [thisReceiver, ...callArguments(e, call.callee, call.args)];
              return `${resolvedName}(${argumentsText.join(", ")})`;
            }
          }
        }
        const overloadedName = resolveOverloadedFunctionCall(e, call);
        const calleeText = overloadedName ?? emitExpression(e, call.callee, PREC_MEMBER, "left");
        const argumentsText = callArguments(e, call.callee, call.args).join(", ");
        const isClassCall =
          call.optional !== true &&
          isConstructableCallee(e, call.callee);
        return isClassCall
          ? `new ${calleeText}(${argumentsText})`
          : `${calleeText}${call.optional ? "?." : ""}(${argumentsText})`;
      }
      case NodeKind.NewExpression: {
        const newExpression = expression as NewExpression;
        let base = runtimeOperand(newExpression.callee);
        while (base instanceof MemberExpression) base = runtimeOperand(base.object);
        const calleeText = wrap(emitExpression(e, newExpression.callee, PREC_MEMBER, "left"), base instanceof CallExpression);
        if (newExpression.args) {
          return `new ${calleeText}(${callArguments(e, newExpression.callee, newExpression.args).join(", ")})`;
        }
        return `new ${calleeText}`;
      }
      case NodeKind.UnaryExpression: {
        const unary = expression as UnaryExpression;
        if (unary.operator === "delete" && unary.argument instanceof Identifier && unary.argument.name === "%") return "true";
        if (unary.operator === "go") {
          // `go expr` is a compile-time marker that opts out of sync auto-await; emit the inner
          // expression unchanged so the underlying Promise flows through untouched.
          return emitExpression(e, unary.argument, parentPrecedence, side);
        }
        const unaryOperatorMethod = resolveUnaryOperatorMethod(e, unary);
        if (unaryOperatorMethod) {
          const argumentText = emitExpression(e, unary.argument, PREC_MEMBER, "left");
          return `${argumentText}.${unaryOperatorMethod.emittedName}()`;
        }
        const unaryOperator =
          unary.operator === "typeof" ||
          unary.operator === "void" ||
          unary.operator === "delete" ||
          unary.operator === "await" ||
          unary.operator === "yield" ||
          unary.operator === "yield*"
            ? `${unary.operator} `
            : unary.operator;
        const operand = emitExpression(e, unary.argument, PREC_UNARY, "right");
        // Adjacent signs would become an increment or decrement token.
        const separate = (unaryOperator === "+" || unaryOperator === "-") && operand.startsWith(unaryOperator);
        const unaryText = unaryOperator + wrap(operand, separate);
        if (unary.operator === "-" && isBuiltinTypeNamed(e.expressionTypes?.get(expression), "int")) {
          currentPrecedence = PREC_MEMBER;
          return `(${unaryText} | 0)`;
        }
        if (isLongExpression(e, expression)) currentPrecedence = PREC_MEMBER;
        return wrapLongExpressionIfNeeded(e, expression, unaryText);
      }
      case NodeKind.UpdateExpression: {
        const update = expression as UpdateExpression;
        const delegateUpdate = emitVariableDelegateUpdate(e, update);
        if (delegateUpdate) {
          return delegateUpdate;
        }
        const extensionUpdate = extensionPropertyWrite(e, update, discarded);
        if (extensionUpdate) return extensionUpdate;
        const integerUpdate = integerWrite(e, update.argument, update.operator === "++" ? "+" : "-", undefined, update.prefix);
        if (integerUpdate) {
          currentPrecedence = PREC_MEMBER;
          return integerUpdate;
        }
        if (update.prefix) {
          return `${update.operator}${emitExpression(e, update.argument, PREC_UNARY, "right")}`;
        }
        return `${emitExpression(e, update.argument, PREC_UPDATE, "left")}${update.operator}`;
      }
      case NodeKind.SpreadExpression:
        return `...${emitExpression(e, (expression as SpreadExpression).argument, PREC_UNARY, "right")}`;
      case NodeKind.NamedArgument:
        // Reached only when a named argument is emitted outside a call's
        // argument list; emit its value so the output stays valid.
        return emitExpression(e, (expression as NamedArgument).value, parentPrecedence, side);
      case NodeKind.ArrayLiteral:
        return array(e, expression as ArrayLiteral);
      case NodeKind.IfStatement:
        return emitControlInitializer(e, expression);
      case NodeKind.ArrayComprehension:
        return comprehension(e, expression as ArrayComprehension);
      case NodeKind.ObjectLiteral: {
        const objectLiteral = expression as ObjectLiteral;
        return `{${objectLiteral.properties
          .map((property) => {
            if (property instanceof ObjectSpreadProperty) {
              return `...${emitListElement(e, property.argument)}`;
            }
            const objectProperty = property as ObjectProperty;
            if (objectProperty.shorthand && objectProperty.value instanceof AssignmentExpression) {
              return emitExpression(e, objectProperty.value);
            }
            if (objectProperty.shorthand && objectProperty.key instanceof Identifier) {
              const identifier = objectProperty.key as Identifier;
              const delegate = e.variableDelegates.get(identifier.name);
              return delegate
                ? `${identifier.name}: ${read(delegate)}`
                : identifier.name;
            }
            const key = emitObjectPropertyKey(e, objectProperty.key, objectProperty.computed);
            if (objectProperty.method && objectProperty.value instanceof FunctionExpression) {
              const fn = objectProperty.value as FunctionExpression;
              const prefix = objectProperty.accessorKind ? objectProperty.accessorKind + " " : asyncEmitPrefix(fn.async, fn.sync);
              return withVariableDelegateShadows<string>(e,
                functionParameterBindingNames(fn.parameters),
                (e) => `${prefix}${key}(${emitFunctionParameters(e, fn.parameters)}) ${scopedBlock(e, fn.body)}`
              );
            }
            return `${key}: ${emitListElement(e, objectProperty.value)}`;
          })
          .join(", ")}}`;
      }
      case NodeKind.ArrowFunctionExpression: {
        const arrow = expression as ArrowFunctionExpression;
        if (arrow.contextualObjectLiteral && !(e.expressionTypes?.get(expression as unknown as Node) instanceof FunctionType)) {
          return emitExpression(e, arrow.contextualObjectLiteral, parentPrecedence, side);
        }
        const receiverInfo = e.receiverLambdas.get(arrow as Node);
        const valueParameters = receiverInfo?.implicitReceiverAlias ? arrow.parameters.slice(1) : arrow.parameters;
        const receiverName = receiverInfo
          ? nextGeneratedSymbol(e, `__vexa_receiver_${sanitizeManglePart(receiverInfo.label)}`)
          : null;
        const valueParameterText = emitFunctionParameters(e, valueParameters);
        const emittedParameters = receiverName
          ? valueParameterText.length > 0 ? `${receiverName}, ${valueParameterText}` : receiverName
          : valueParameterText;
        const parameters = `(${emittedParameters})`;
        const shadowNames = receiverName
          ? [receiverName, ...functionParameterBindingNames(valueParameters)]
          : functionParameterBindingNames(valueParameters);
        return withVariableDelegateShadows<string>(e, shadowNames, (e) => {
          if (receiverInfo && receiverName) {
            e = {
              ...e,
              lambdaReceiverExpression: receiverName,
              lambdaReceiverLabels: new Map(e.lambdaReceiverLabels).set(receiverInfo.label, receiverName),
              extensionReceiverTypeName: typeToString(receiverInfo.receiverType).replace(/<.*$/, "")
            };
          }
          const receiverAlias = receiverInfo?.implicitReceiverAlias && receiverName
            ? `const it = ${receiverName};`
            : "";
          const prefix = `${asyncEmitPrefix(arrow.async, arrow.sync)}${parameters} => `;
          if (arrow.body instanceof BlockStatement) {
            const block = scopedBlock(e, arrow.body as BlockStatement);
            return prefix + (receiverAlias ? `{\n${receiverAlias}${block.slice(1)}` : block);
          }
          const bodyExpression = arrow.body as Expr;
          const scope = withOptionalAssignmentScope<string>(e, () => emitListElement(e, bodyExpression));
          const bodyText = scope.result;
          if (scope.temps.length > 0) {
            const temps = optionalAssignmentDeclaration(scope.temps);
            const declarations = receiverAlias ? `${receiverAlias}\n${temps}` : temps;
            return prefix + `{\n${declarations}\nreturn ${bodyText};\n}`;
          }
          if (receiverAlias) {
            return prefix + `{ ${receiverAlias} return ${bodyText}; }`;
          }
          return prefix + (bodyText.startsWith("{") ? `(${bodyText})` : bodyText);
        });
      }
      case NodeKind.FunctionExpression: {
        const fn = expression as FunctionExpression;
        const name = fn.name ? ` ${fn.name.name}` : "";
        return withVariableDelegateShadows<string>(e,
          functionParameterBindingNames(fn.parameters),
          (e) => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""}${name}(${emitFunctionParameters(e, fn.parameters)}) ${scopedBlock(e, fn.body)}`
        );
      }
      case NodeKind.ClassExpression:
        return classWithName(e, expression as ClassExpression);
      case NodeKind.JsxElement: {
        const element = expression as JsxElement;
        const tag = element.reference ? emitListElement(e, element.reference) : JSON.stringify(element.tagName);
        return jsxCall(e, tag, jsxProperties(e, element.attributes), element.children);
      }
      case NodeKind.JsxFragment:
        return jsxCall(e, e.jsxFragmentFactory, "null", (expression as JsxFragment).children);
      default:
        return "undefined";
    }
  };

  let self: string = emitSelf();
  let effectivePrecedence = currentPrecedence;

  if (isAutoAwaited(e, expression)) {
    // Wrap the (Promise-typed) expression in an implicit `await`. The awaited result binds as a
    // unary expression, so parenthesize the operand when it would otherwise bind looser.
    self = `await ${wrap(self, currentPrecedence < PREC_UNARY)}`;
    effectivePrecedence = PREC_UNARY;
  }

  if (effectivePrecedence < parentPrecedence || parentPrecedence === PREC_MEMBER && expression.groupCloseToken && isOptionalChain(expression)) {
    return `(${self})`;
  }

  if (effectivePrecedence === parentPrecedence && expression instanceof AssignmentExpression && side === "left") {
    return `(${self})`;
  }

  return self;
}

export function emitFunctionParameters(e: Emitter, parameters: FunctionParameter[]): string {
  return parameters
    .filter((parameter) => parameter.thisParameter !== true)
    .map((parameter) => {
      const restPrefix = parameter.rest ? "..." : "";
      if (parameter.defaultValue) {
        return `${restPrefix}${bindingName(e, parameter.name)} = ${emitListElement(e, parameter.defaultValue)}`;
      }
      return `${restPrefix}${bindingName(e, parameter.name)}`;
    })
    .join(", ");
}

export function emitDefaultExpression(e: Emitter, expression: Expr): string {
  return expression instanceof ClassExpression && !expression.name
    ? classWithName(e, expression, undefined, "default")
    : emitExpression(e, expression);
}

function shouldWrapExpressionStatement(expression: Expr): boolean {
  if (!(expression instanceof AssignmentExpression)) {
    return false;
  }
  const left = (expression as AssignmentExpression).left;
  return left instanceof ObjectLiteral || left instanceof ArrayLiteral;
}

const hostIntrinsics = new Map(Object.entries(hostIntrinsicExpressions));

export function extensionProperty(e: Emitter, property: VarStatement, receiverType: string, prefix: string): string {
  e = { ...e, extensionThis: true, extensionReceiverTypeName: receiverType };
  if (property.accessors && property.accessors.length > 0) {
    const propertyName = (property.name as Identifier).name;
    const getter = property.accessors.find((accessor) => accessor.accessorKind === "get");
    const setter = property.accessors.find((accessor) => accessor.accessorKind === "set");
    const emittedStatements: string[] = [];
    if (getter) {
      emittedStatements.push(
        `${prefix}const ${extensionPropertyRuntimeName(receiverType, propertyName)} = ($this) => ${scopedBlock(e, getter.body)};`
      );
    }
    if (setter) {
      const setterParameter = setter.parameters[0]
        ? emitFunctionParameters(e, setter.parameters)
        : "newValue";
      emittedStatements.push(
        `${prefix}const ${extensionPropertySetterRuntimeName(receiverType, propertyName)} = ($this, ${setterParameter}) => ${scopedBlock(e, setter.body)};`
      );
    }
    return emittedStatements.join("\n");
  }
  return `${prefix}const ${extensionPropertyRuntimeName(receiverType, (property.name as Identifier).name)} = ($this) => ${property.initializer ? emitExpression(e, property.initializer) : "undefined"};`;
}

export function emitStatement(statement: Statement, hoisted?: string[]): string {
  return statementCode(newEmitter(new Program([statement])), statement, hoisted);
}

export function statementCode(e: Emitter, statement: Statement, hoisted?: string[]): string {
  switch (statement.kind) {
    case NodeKind.ExportStatement: {
      return exportCode(e, statement as ExportStatement, hoisted);
    }
    case NodeKind.ImportStatement: {
      return importCode(e, statement as ImportStatement);
    }
    case NodeKind.VarStatement: {
      const property = statement as VarStatement;
      if (property.receiverType) {
        return extensionProperty(e, property, property.receiverType.name, "");
      }
      return variableStatement(e, property);
    }
    case NodeKind.EnumStatement:
      return emitEnumStatement(e, statement as EnumStatement);
    case NodeKind.FunctionStatement: {
      const fn = statement as FunctionStatement;
      if (fn.declared || fn.missingBody) {
        return "";
      }
      if (fn.receiverType) {
        // Extension methods/operators are emitted as standalone receiver-mangled
        // functions whose first parameter is the receiver (`$this`). Implicit
        // member references and `this` inside the body resolve to `$this`.
        const emittedName = functionName(e, fn);
        const visibleParameters = emitFunctionParameters(e, fn.parameters);
        const parameterList = visibleParameters.length > 0 ? `$this, ${visibleParameters}` : "$this";
        e = { ...e, extensionThis: true, extensionReceiverTypeName: fn.receiverType.name };
        return withVariableDelegateShadows<string>(e,
          functionParameterBindingNames(fn.parameters),
          (e) => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""} ${emittedName}(${parameterList}) ${scopedBlock(e, fn.body)}`
        );
      }
      const emittedName = functionName(e, fn);
      return withVariableDelegateShadows<string>(e,
        functionParameterBindingNames(fn.parameters),
        (e) => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""} ${emittedName}(${emitFunctionParameters(e, fn.parameters)}) ${scopedBlock(e, fn.body)}`
      );
    }
    case NodeKind.ClassStatement: {
      const classStatement = statement as ClassStatement;
      if (foreignLibraryForClass(classStatement)) {
        return foreignLibrary(e, classStatement, annotatedName(e, classStatement.name.name));
      }
      if (foreignStructForClass(classStatement)) {
        return foreignStruct(e, classStatement, annotatedName(e, classStatement.name.name));
      }
      if (classStatement.declared) {
        return "";
      }
      return classWithName(e, classStatement, annotatedName(e, classStatement.name.name));
    }
    case NodeKind.NamespaceStatement:
      return emitNamespaceStatement(e, statement as NamespaceStatement);
    case NodeKind.InterfaceStatement:
    case NodeKind.TypeAliasStatement:
      return "";
    case NodeKind.ExprStatement: {
      const expression = (statement as ExprStatement).expression;
      const emitted = emitExpression(e, expression, 0, "left", true);
      return shouldWrapExpressionStatement(expression) ? `(${emitted});` : `${emitted};`;
    }
    case NodeKind.EmptyStatement:
      return ";";
    case NodeKind.DebuggerStatement:
      return "debugger;";
    case NodeKind.BlockStatement:
      return block(e, statement as BlockStatement);
    case NodeKind.WhileStatement: {
      const whileStatement = statement as WhileStatement;
      return `while (${emitExpression(e, whileStatement.condition)}) ${statementCode(e, whileStatement.body)}`;
    }
    case NodeKind.WithStatement: {
      const withStatement = statement as WithStatement;
      return `with (${emitExpression(e, withStatement.object)}) ${statementCode(e, withStatement.body)}`;
    }
    case NodeKind.LabeledStatement: {
      const labeled = statement as LabeledStatement;
      return `${labeled.label.name}: ${statementCode(e, labeled.body)}`;
    }
    case NodeKind.DoWhileStatement: {
      const doWhileStatement = statement as DoWhileStatement;
      return `do ${statementCode(e, doWhileStatement.body)} while (${emitExpression(e, doWhileStatement.condition)});`;
    }
    case NodeKind.ForStatement:
      return forLoop(e, statement as ForStatement);
    case NodeKind.IfStatement: {
      const ifStatement = statement as IfStatement;
      if (ifStatement.elseBranch) {
        return `if (${emitExpression(e, ifStatement.condition)}) ${statementCode(e, ifStatement.thenBranch)} else ${statementCode(e, ifStatement.elseBranch)}`;
      }
      return `if (${emitExpression(e, ifStatement.condition)}) ${statementCode(e, ifStatement.thenBranch)}`;
    }
    case NodeKind.SwitchStatement: {
      const switchStatement = statement as SwitchStatement;
      const cases: string = switchStatement.cases
        .map((switchCase): string => {
          const head = switchCase.test
            ? `case ${emitExpression(e, switchCase.test)}:`
            : "default:";
          const body: string = switchCase.consequent.map((consequent) => statementCode(e, consequent)).join("\n");
          return `${head}${body.length > 0 ? `\n${body}` : ""}`;
        })
        .join("\n");
      return `switch (${emitExpression(e, switchStatement.discriminant)}) {${cases.length > 0 ? `\n${cases}\n` : ""}}`;
    }
    case NodeKind.ReturnStatement: {
      const returnStatement = statement as ReturnStatement;
      if (returnStatement.expression) {
        return `return ${emitExpression(e, returnStatement.expression)};`;
      }
      return "return;";
    }
    case NodeKind.ThrowStatement: {
      const throwStatement = statement as ThrowStatement;
      return `throw ${emitExpression(e, throwStatement.expression)};`;
    }
    case NodeKind.TryStatement: {
      return tryStatementCode(e, statement as TryStatement);
    }
    case NodeKind.ContinueStatement: {
      const label: Identifier | undefined = (statement as import("compiler/syntax/ast").ContinueStatement).label;
      return label ? `continue ${label.name};` : "continue;";
    }
    case NodeKind.BreakStatement: {
      const label: Identifier | undefined = (statement as import("compiler/syntax/ast").BreakStatement).label;
      return label ? `break ${label.name};` : "break;";
    }
    default:
      return "";
  }
}

export function emitProgram(
  program: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  implicitReceiverIdentifiers?: ReadonlySet<Node>,
  autoAwaitExpressions?: ReadonlySet<Node>,
  options: EmitOptions = {},
  asyncForStatements?: ReadonlySet<Node>
): string {
  const runtimeContext = createEmitProgramRuntimeContext(program, expressionTypes, options);
  return emitProgramStatements(
    program,
    expressionTypes,
    program,
    implicitReceiverIdentifiers,
    autoAwaitExpressions,
    runtimeContext,
    new Map(),
    asyncForStatements
  ).join("\n");
}

interface EmitProgramRuntimeContext extends DecoratorOptions {
  extensionBindings?: ModuleExtensionBindings | undefined;
  overloads: Map<string, RuntimeOverloadInfo[]>;
  operators: Map<string, RuntimeOperatorInfo[]>;
  extensionMethods: Map<string, RuntimeExtensionMethodInfo[]>;
  importedExtensionRuntimeNames: Map<string, string[]>;
  extensionProperties: Map<string, string>;
  extensionPropertySetters: Map<string, string>;
  classNames: Set<string>;
  foreignStructNames: Set<string>;
  interfaceNames: Set<string>;
  interfaceMembers: Map<string, InterfaceStatement["members"]>;
  constructableOnlyNames: Set<string>;
  runtimeConstructorNames: Set<string>;
  moduleObjectNames: Set<string>;
  parameterNames: Map<string, string[]>;
  javaScriptImplementations: Map<string, JavaScriptImplementationInfo>;
  jsNames: Map<string, string>;
  variableDelegateDeclarations: ReadonlyMap<Node, RuntimeVariableDelegateInfo>;
  enumInfos: Map<string, RuntimeEnumInfo>;
  sourceLanguage: "vexa" | "typescript";
  moduleFormat: "esm" | "commonjs";
  rewriteImportExtensions: boolean;
  jsxFactory: string;
  jsxFragmentFactory: string;
}

export interface EmitProgramRuntimeSeed {
  overloadBuckets: Map<string, FunctionStatement[]>;
  operators: Map<string, RuntimeOperatorInfo[]>;
  extensionMethods: Map<string, RuntimeExtensionMethodInfo[]>;
  importedExtensionRuntimeNames: Map<string, string[]>;
  extensionProperties: Map<string, string>;
  extensionPropertySetters: Map<string, string>;
  classNames: Set<string>;
  valueDelegateClassNames: Set<string>;
  interfaceNames: Set<string>;
  interfaceMembers: Map<string, InterfaceStatement["members"]>;
  interfaceMethodNames: Map<string, Set<string>>;
  constructableCandidates: Array<{ variableName: string; typeName: string }>;
  moduleObjectNames: Set<string>;
  parameterNames: Map<string, string[]>;
  javaScriptImplementations: Map<string, JavaScriptImplementationInfo>;
  jsNames: Map<string, string>;
  enumInfos: Map<string, RuntimeEnumInfo>;
}

function appendMapArrayValue<T>(map: Map<string, T[]>, key: string, value: T): void {
  const existing = map.get(key);
  if (existing) {
    existing.push(value);
    return;
  }
  map.set(key, [value]);
}

function appendUniqueMapArrayValue(map: Map<string, string[]>, key: string, value: string): void {
  const existing = map.get(key);
  if (existing) {
    if (!existing.includes(value)) {
      existing.push(value);
    }
    return;
  }
  map.set(key, [value]);
}

function cloneMapArrayValues<T>(map: Map<string, T[]>): Map<string, T[]> {
  const clone = new Map<string, T[]>();
  for (const [key, values] of map) {
    clone.set(key, [...values]);
  }
  return clone;
}

function cloneSetMapValues<T>(map: Map<string, Set<T>>): Map<string, Set<T>> {
  const clone = new Map<string, Set<T>>();
  for (const [key, values] of map) {
    clone.set(key, new Set(values));
  }
  return clone;
}

function cloneRuntimeSeed(seed: EmitProgramRuntimeSeed): EmitProgramRuntimeSeed {
  return {
    overloadBuckets: cloneMapArrayValues(seed.overloadBuckets),
    operators: cloneMapArrayValues(seed.operators),
    extensionMethods: cloneMapArrayValues(seed.extensionMethods),
    importedExtensionRuntimeNames: cloneMapArrayValues(seed.importedExtensionRuntimeNames),
    extensionProperties: new Map(seed.extensionProperties),
    extensionPropertySetters: new Map(seed.extensionPropertySetters),
    classNames: new Set(seed.classNames),
    valueDelegateClassNames: new Set(seed.valueDelegateClassNames),
    interfaceNames: new Set(seed.interfaceNames),
    interfaceMembers: new Map(seed.interfaceMembers),
    interfaceMethodNames: cloneSetMapValues(seed.interfaceMethodNames),
    constructableCandidates: [...seed.constructableCandidates],
    moduleObjectNames: new Set(seed.moduleObjectNames),
    parameterNames: cloneMapArrayValues(seed.parameterNames),
    javaScriptImplementations: new Map(seed.javaScriptImplementations),
    jsNames: new Map(seed.jsNames),
    enumInfos: new Map(seed.enumInfos)
  };
}

function emptyEmitProgramRuntimeSeed(): EmitProgramRuntimeSeed {
  return {
    overloadBuckets: new Map<string, FunctionStatement[]>(),
    operators: new Map<string, RuntimeOperatorInfo[]>(),
    extensionMethods: new Map<string, RuntimeExtensionMethodInfo[]>(),
    importedExtensionRuntimeNames: new Map<string, string[]>(),
    extensionProperties: new Map<string, string>(),
    extensionPropertySetters: new Map<string, string>(),
    classNames: new Set<string>(),
    valueDelegateClassNames: new Set<string>(),
    interfaceNames: new Set<string>(),
    interfaceMembers: new Map<string, InterfaceStatement["members"]>(),
    interfaceMethodNames: new Map<string, Set<string>>(),
    constructableCandidates: [],
    moduleObjectNames: new Set<string>(),
    parameterNames: new Map<string, string[]>(),
    javaScriptImplementations: new Map<string, JavaScriptImplementationInfo>(),
    jsNames: new Map<string, string>(),
    enumInfos: new Map<string, RuntimeEnumInfo>()
  };
}

export function createEmitProgramRuntimeSeed(
  contextProgram: Program,
  baseSeed?: EmitProgramRuntimeSeed,
  includeOverload?: (statement: Statement) => boolean
): EmitProgramRuntimeSeed {
  const seed: EmitProgramRuntimeSeed = baseSeed
    ? cloneRuntimeSeed(baseSeed)
    : emptyEmitProgramRuntimeSeed();
  const overloadBuckets: Map<string, FunctionStatement[]> = seed.overloadBuckets;
  const operators: Map<string, RuntimeOperatorInfo[]> = seed.operators;
  const extensionMethods: Map<string, RuntimeExtensionMethodInfo[]> = seed.extensionMethods;
  const importedExtensionRuntimeNames: Map<string, string[]> = seed.importedExtensionRuntimeNames;
  const extensionProperties: Map<string, string> = seed.extensionProperties;
  const extensionPropertySetters: Map<string, string> = seed.extensionPropertySetters;
  const classNames: Set<string> = seed.classNames;
  const valueDelegateClassNames: Set<string> = seed.valueDelegateClassNames;
  const interfaceNames: Set<string> = seed.interfaceNames;
  const interfaceMembers: Map<string, InterfaceStatement["members"]> = seed.interfaceMembers;
  const interfaceMethodNames: Map<string, Set<string>> = seed.interfaceMethodNames;
  const constructableCandidates: Array<{ variableName: string; typeName: string }> = seed.constructableCandidates;
  const moduleObjectNames: Set<string> = seed.moduleObjectNames;
  const parameterNames: Map<string, string[]> = seed.parameterNames;
  const javaScriptImplementations: Map<string, JavaScriptImplementationInfo> = seed.javaScriptImplementations;
  const jsNames: Map<string, string> = seed.jsNames;
  const enumInfos: Map<string, RuntimeEnumInfo> = seed.enumInfos;

  for (const statement of contextProgram.body) {
    const candidate = unwrapExportedDeclaration(statement);
    if (!candidate) {
      continue;
    }

    const jsName = candidate.jsName ?? statement.jsName;
    if (jsName !== undefined) {
      if (
        candidate instanceof FunctionStatement ||
        candidate instanceof ClassStatement ||
        candidate instanceof EnumStatement ||
        candidate instanceof InterfaceStatement
      ) {
        const named = candidate as unknown as { name: Identifier };
        jsNames.set(named.name.name, jsName);
      } else if (candidate instanceof VarStatement) {
        const variable = candidate as VarStatement;
        if (variable.name instanceof Identifier) {
          jsNames.set((variable.name as Identifier).name, jsName);
        }
      }
    }

    if (candidate instanceof FunctionStatement) {
      const fn = candidate as FunctionStatement;
      if (fn.jsInline !== undefined) {
        javaScriptImplementations.set(fn.name.name, { template: fn.jsInline, parameters: fn.parameters });
      }
      if (!fn.receiverType) {
        if (!fn.declared && (includeOverload?.(statement) ?? true)) {
          appendMapArrayValue(overloadBuckets, fn.name.name, fn);
        }
        if (!parameterNames.has(fn.name.name)) {
          parameterNames.set(fn.name.name, functionParameterNames(fn.parameters));
        }
        continue;
      }
      const emittedName = runtimeName(fn);
      if (fn.operator) {
        const info: RuntimeOperatorInfo = {
          operator: fn.operator,
          emittedName,
          parameterTypes: visibleParameterTypeNames(fn.parameters),
          hasBody: fn.missingBody !== true,
          rest: fn.parameters.some((parameter) => parameter.rest === true),
          extension: true
        };
        appendMapArrayValue(operators, fn.receiverType.name, info);
        appendUniqueMapArrayValue(importedExtensionRuntimeNames, `operator${fn.operator}`, emittedName);
      } else {
        const info: RuntimeExtensionMethodInfo = {
          name: fn.name.name,
          emittedName,
          parameterTypes: visibleParameterTypeNames(fn.parameters),
          hasBody: fn.missingBody !== true,
          rest: fn.parameters.some((parameter) => parameter.rest === true),
          universal: (fn.typeParameters ?? []).some((parameter) => parameter.name.name === fn.receiverType!.name)
        };
        appendMapArrayValue(extensionMethods, fn.receiverType.name, info);
        appendUniqueMapArrayValue(importedExtensionRuntimeNames, fn.name.name, emittedName);
      }
      continue;
    }

    if (candidate instanceof ClassStatement) {
      const classStatement = candidate as ClassStatement;
      classNames.add(classStatement.name.name);
      if (classHasValueDelegateMember(classStatement)) {
        valueDelegateClassNames.add(classStatement.name.name);
      }
      if (!parameterNames.has(classStatement.name.name)) {
        const primaryNames = (classStatement.primaryConstructorParameters ?? [])
          .map((parameter) => parameterBindingName(parameter.name))
          .filter((name): name is string => name !== null);
        if (primaryNames.length > 0) {
          parameterNames.set(classStatement.name.name, primaryNames);
        } else {
          const constructor = classStatement.members.find(
            (member): member is ClassMethodMember =>
              member instanceof ClassMethodMember && member.name.name === "constructor"
          );
          if (constructor) {
            parameterNames.set(classStatement.name.name, functionParameterNames(constructor.parameters));
          }
        }
      }
      for (const member of classStatement.members) {
        if (!(member instanceof ClassMethodMember) || !member.operator) {
          continue;
        }
        const operatorMember = member as ClassMethodMember;
        const operatorInfo: RuntimeOperatorInfo = {
          operator: operatorMember.operator!,
          emittedName: operatorRuntimeName(operatorMember.operator!, operatorMember.parameters),
          parameterTypes: operatorMember.parameters.map(parameterTypeName),
          hasBody: operatorMember.missingBody !== true,
          rest: operatorMember.parameters.some((parameter) => parameter.rest === true),
          extension: false
        };
        appendMapArrayValue(operators, classStatement.name.name, operatorInfo);
      }
      continue;
    }

    if (candidate instanceof InterfaceStatement) {
      const interfaceStatement = candidate as InterfaceStatement;
      interfaceNames.add(interfaceStatement.name.name);
      interfaceMembers.set(interfaceStatement.name.name, interfaceStatement.members);
      const names = interfaceMethodNames.get(interfaceStatement.name.name) ?? new Set<string>();
      for (const member of interfaceStatement.members) {
        if (member instanceof InterfaceMethodMember) {
          names.add(member.name.name);
        }
      }
      interfaceMethodNames.set(interfaceStatement.name.name, names);
      continue;
    }

    if (candidate instanceof EnumStatement) {
      enumInfos.set(candidate.name.name, runtimeEnumInfo(candidate));
      continue;
    }

    if (candidate instanceof VarStatement) {
      const variable = candidate as VarStatement;
      if (variable.receiverType && variable.name instanceof Identifier) {
        extensionProperties.set((variable.name as Identifier).name, variable.receiverType.name);
        if (variable.accessors?.some((accessor) => accessor.accessorKind === "set")) {
          extensionPropertySetters.set((variable.name as Identifier).name, variable.receiverType.name);
        }
      }
      if (variable.name instanceof Identifier) {
        const typeName = variable.typeAnnotation?.name;
        if (typeName) {
          const objectTypeMembers = parseObjectTypeAnnotation(typeName);
          if (objectTypeMembers) {
            const callableKinds = interfaceMethodNames.get(typeName) ?? new Set<string>();
            for (const member of objectTypeMembers) {
              if (member.name === "constructor") {
                callableKinds.add("constructor");
              }
              if (member.callSignature) {
                callableKinds.add("call");
              }
            }
            interfaceMethodNames.set(typeName, callableKinds);
          }
          constructableCandidates.push({ variableName: variable.name.name, typeName });
        }
      }
    }
  }

  return {
    overloadBuckets,
    operators,
    extensionMethods,
    importedExtensionRuntimeNames,
    extensionProperties,
    extensionPropertySetters,
    classNames,
    valueDelegateClassNames,
    interfaceNames,
    interfaceMembers,
    interfaceMethodNames,
    constructableCandidates,
    moduleObjectNames,
    parameterNames,
    javaScriptImplementations,
    jsNames,
    enumInfos
  };
}

function distinctRuntimeOverloads(name: string, functions: readonly FunctionStatement[]): RuntimeOverloadInfo[] {
  const overloads = new Map<string, RuntimeOverloadInfo>();
  for (const fn of functions) {
    const emittedName = overloadName(name, fn.parameters);
    const existing = overloads.get(emittedName);
    if (!existing || !existing.hasBody && fn.missingBody !== true) {
      overloads.set(emittedName, {
        emittedName,
        typeParameters: (fn.typeParameters ?? []).map(parameter => parameter.name.name),
        parameterTypes: visibleParameterTypeNames(fn.parameters),
        hasBody: fn.missingBody !== true,
        rest: fn.parameters.some((parameter) => parameter.rest === true)
      });
    }
  }
  return [...overloads.values()];
}

export function createEmitProgramRuntimeContext(
  contextProgram: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  options: EmitOptions = {},
  baseSeed?: EmitProgramRuntimeSeed
): EmitProgramRuntimeContext {
  const seed = baseSeed ? cloneRuntimeSeed(baseSeed) : createEmitProgramRuntimeSeed(new Program([]));
  const overloadBuckets = seed.overloadBuckets;
  const operators = seed.operators;
  const extensionMethods = seed.extensionMethods;
  const importedExtensionRuntimeNames = seed.importedExtensionRuntimeNames;
  const extensionProperties = seed.extensionProperties;
  const extensionPropertySetters = seed.extensionPropertySetters;
  const classNames = seed.classNames;
  const valueDelegateClassNames = seed.valueDelegateClassNames;
  const interfaceNames = seed.interfaceNames;
  const interfaceMembers = seed.interfaceMembers;
  const interfaceMethodNames = seed.interfaceMethodNames;
  const enumInfos = seed.enumInfos;
  const constructableOnlyNames = new Set<string>();
  const runtimeConstructorNames = new Set<string>();
  const moduleObjectNames = new Set<string>(seed.moduleObjectNames);
  const constructableCandidates = seed.constructableCandidates;
  const parameterNames = seed.parameterNames;
  const javaScriptImplementations = seed.javaScriptImplementations;
  const jsNames = seed.jsNames;
  const importedOverloadAliases: Array<{ importedName: string; localName: string }> = [];
  const unresolvedPropertyImports = new Set<string>();

  for (const statement of contextProgram.body) {
    if (statement instanceof ImportStatement) {
      const importStatement = statement as ImportStatement;
      if (importStatement.defaultImport instanceof Identifier) {
        moduleObjectNames.add(importStatement.defaultImport.name);
      }
      if (importStatement.namespaceImport instanceof Identifier) {
        moduleObjectNames.add(importStatement.namespaceImport.name);
      }
      for (const specifier of importStatement.specifiers) {
        const localName = (specifier.local ?? specifier.imported).name;
        const origin = options.importedSymbols?.get(localName)?.declarationOrigin;
        // A forwarding module may rename the class before the local import.
        importedOverloadAliases.push({ importedName: origin?.exportedName ?? specifier.imported.name, localName });
        if (origin && localName !== origin.exportedName) {
          const declaration = unwrapExportedDeclaration(origin.statement);
          if (declaration instanceof EnumStatement) enumInfos.set(localName, runtimeEnumInfo(declaration));
        }
        if (options.allowUnresolvedExtensionProperties && !importStatement.typeOnly && !specifier.typeOnly) {
          unresolvedPropertyImports.add(localName);
        }
      }
    }

    const statementSeed = createEmitProgramRuntimeSeed(
      new Program([statement]),
      undefined,
      () => options.sourceLanguage !== "typescript"
    );
    for (const [name, functions] of statementSeed.overloadBuckets) {
      const existing = overloadBuckets.get(name);
      if (existing) {
        existing.push(...functions);
      } else {
        overloadBuckets.set(name, [...functions]);
      }
    }
    for (const [key, values] of statementSeed.operators) {
      for (const value of values) {
        appendMapArrayValue(operators, key, value);
      }
    }
    for (const [key, values] of statementSeed.extensionMethods) {
      for (const value of values) {
        appendMapArrayValue(extensionMethods, key, value);
      }
    }
    for (const [key, value] of statementSeed.extensionProperties) {
      extensionProperties.set(key, value);
    }
    for (const [key, value] of statementSeed.extensionPropertySetters) {
      extensionPropertySetters.set(key, value);
    }
    for (const value of statementSeed.classNames) {
      classNames.add(value);
    }
    for (const value of statementSeed.valueDelegateClassNames) {
      valueDelegateClassNames.add(value);
    }
    for (const value of statementSeed.interfaceNames) {
      interfaceNames.add(value);
    }
    for (const [key, value] of statementSeed.interfaceMembers) {
      interfaceMembers.set(key, value);
    }
    for (const [key, values] of statementSeed.interfaceMethodNames) {
      const existing = interfaceMethodNames.get(key) ?? new Set<string>();
      for (const value of values) {
        existing.add(value);
      }
      interfaceMethodNames.set(key, existing);
    }
    constructableCandidates.push(...statementSeed.constructableCandidates);
    for (const [key, value] of statementSeed.parameterNames) {
      if (!parameterNames.has(key)) {
        parameterNames.set(key, value);
      }
    }
    for (const [key, value] of statementSeed.javaScriptImplementations) {
      javaScriptImplementations.set(key, value);
    }
    for (const [key, value] of statementSeed.jsNames) {
      jsNames.set(key, value);
    }
    for (const [key, value] of statementSeed.enumInfos) {
      enumInfos.set(key, value);
    }
  }

  for (const candidate of constructableCandidates) {
    const methodNames = interfaceMethodNames.get(candidate.typeName);
    if (methodNames?.has("constructor")) {
      runtimeConstructorNames.add(candidate.variableName);
      if (!methodNames.has("call") && candidate.variableName !== "Boolean") {
        constructableOnlyNames.add(candidate.variableName);
      }
    }
  }


  const overloads = new Map<string, RuntimeOverloadInfo[]>();
  for (const [name, functions] of overloadBuckets) {
    if (functions.length <= 1) {
      continue;
    }
    const distinct = distinctRuntimeOverloads(name, functions);
    if (distinct.length > 1) overloads.set(name, distinct);
  }

  for (const { importedName, localName } of importedOverloadAliases) {
    if (localName === importedName) {
      continue;
    }
    if (classNames.has(importedName)) {
      classNames.add(localName);
      const parameters = parameterNames.get(importedName);
      if (parameters && !parameterNames.has(localName)) {
        parameterNames.set(localName, parameters);
      }
    }
    const functions = overloadBuckets.get(importedName);
    if (!functions || functions.length <= 1) {
      continue;
    }
    const distinct = distinctRuntimeOverloads(localName, functions);
    if (distinct.length > 1) overloads.set(localName, distinct);
  }

  if (unresolvedPropertyImports.size > 0) {
    walkAst(contextProgram, (node) => {
      const assignment = node instanceof AssignmentExpression && node.operator === "=" ? node : null;
      const member = assignment ? assignment.left : node;
      if (!(member instanceof MemberExpression) || member.computed || !(member.property instanceof Identifier)) {
        return;
      }
      const name = member.property.name;
      const properties = assignment ? extensionPropertySetters : extensionProperties;
      if (!unresolvedPropertyImports.has(name) || properties.has(name) || classNames.has(name) ||
          importedExtensionRuntimeNames.has(name) || !isUnknownType(expressionTypes?.get(member))) {
        return;
      }
      const receiver = expressionTypes?.get(member.object);
      if (receiver instanceof ArrayType || receiver instanceof TupleType) {
        properties.set(name, "Array");
      } else if (receiver instanceof BuiltinType || receiver instanceof NamedType) {
        properties.set(name, receiver.name === "int" ? "number" : receiver.name);
      }
    });
  }

  const variableDelegateDeclarations = collectVariableDelegateDeclarations(
    jsNames,
    contextProgram,
    expressionTypes,
    valueDelegateClassNames
  );
  const foreignStructNames = new Set<string>();
  for (const rawStatement of contextProgram.body) {
    const candidate = unwrapExportedDeclaration(rawStatement);
    if (candidate instanceof ClassStatement && isForeignStructClass(candidate)) {
      foreignStructNames.add(candidate.name.name);
    }
  }

  return {
    overloads,
    extensionBindings: options.extensionBindings,
    operators,
    extensionMethods,
    importedExtensionRuntimeNames,
    extensionProperties,
    extensionPropertySetters,
    classNames,
    foreignStructNames,
    interfaceNames,
    interfaceMembers,
    constructableOnlyNames,
    runtimeConstructorNames,
    moduleObjectNames,
    parameterNames,
    javaScriptImplementations,
    jsNames,
    variableDelegateDeclarations,
    enumInfos,
    ...decoratorOptions(options),
    sourceLanguage: options.sourceLanguage ?? "vexa",
    moduleFormat: options.moduleFormat ?? "esm",
    rewriteImportExtensions: options.rewriteImportExtensions ?? false,
    jsxFactory: options.jsxFactory ?? DEFAULT_JSX_FACTORY,
    jsxFragmentFactory: options.jsxFragmentFactory ?? DEFAULT_JSX_FRAGMENT_FACTORY
  };
}

export interface EmittedProgramStatement {
  statement: Statement;
  emitted: string;
}

export function emitProgramStatements(
  program: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  contextProgram: Program = program,
  implicitReceiverIdentifiers: ReadonlySet<Node> = new Set(),
  autoAwaitExpressions: ReadonlySet<Node> = new Set(),
  runtimeContext: EmitProgramRuntimeContext = createEmitProgramRuntimeContext(contextProgram, expressionTypes),
  staticImplicitReceiverIdentifiers: ReadonlyMap<Node, string> = new Map(),
  asyncForStatements: ReadonlySet<Node> = new Set()
): string[] {
  const pairs = emitProgramStatementPairs(
    program,
    expressionTypes,
    contextProgram,
    implicitReceiverIdentifiers,
    autoAwaitExpressions,
    runtimeContext,
    staticImplicitReceiverIdentifiers,
    new Map(),
    asyncForStatements
  );
  const statements: string[] = [];
  for (const pair of pairs) {
    if (pair.emitted.trim() !== "") statements.push(pair.emitted);
  }
  return statements;
}

function newEmitter(
  program: Program,
  runtimeContext: EmitProgramRuntimeContext = createEmitProgramRuntimeContext(program),
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  implicitReceiverIdentifiers: ReadonlySet<Node> = new Set(),
  autoAwaitExpressions: ReadonlySet<Node> = new Set(),
  staticImplicitReceiverIdentifiers: ReadonlyMap<Node, string> = new Map(),
  implicitReceiverExtensionIdentifiers: ReadonlyMap<Node, string> = new Map(),
  asyncForStatements: ReadonlySet<Node> = new Set(),
  receiverLambdas: ReadonlyMap<Node, ReceiverLambdaInfo> = new Map()
): Emitter {
  return {
    ...runtimeContext,
    extensionThis: false,
    extensionReceiverTypeName: null,
    lambdaReceiverExpression: null,
    lambdaReceiverLabels: new Map(),
    variableDelegates: new Map(),
    expressionTypes,
    implicitReceiverIdentifiers,
    autoAwaitExpressions,
    staticImplicitReceiverIdentifiers,
    implicitReceiverExtensionIdentifiers,
    asyncForStatements,
    receiverLambdas,
    decorators: { root: program, ...decoratorOptions(runtimeContext) },
    generatedSymbolCounter: 0
  };
}

export function emitProgramStatementPairs(
  program: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  contextProgram: Program = program,
  implicitReceiverIdentifiers?: ReadonlySet<Node>,
  autoAwaitExpressions?: ReadonlySet<Node>,
  runtimeContext: EmitProgramRuntimeContext = createEmitProgramRuntimeContext(contextProgram, expressionTypes),
  staticImplicitReceiverIdentifiers?: ReadonlyMap<Node, string>,
  implicitReceiverExtensionIdentifiers?: ReadonlyMap<Node, string>,
  asyncForStatements?: ReadonlySet<Node>,
  receiverLambdas?: ReadonlyMap<Node, ReceiverLambdaInfo>
): EmittedProgramStatement[] {
  const e = newEmitter(
    program, runtimeContext, expressionTypes, implicitReceiverIdentifiers, autoAwaitExpressions,
    staticImplicitReceiverIdentifiers, implicitReceiverExtensionIdentifiers, asyncForStatements, receiverLambdas
  );
  const hoisted: string[] | undefined = runtimeContext.moduleFormat === "commonjs" && hasRuntimeImports(program) ? [] : undefined;
  const scope = withVariableDelegateScope(e, program.body, (e) =>
    withOptionalAssignmentScope<EmittedProgramStatement[]>(e, () => program.body.map((statement): EmittedProgramStatement => ({
      statement,
      emitted: withDecoratorRuntime(e, statement, hoisted)
    })))
  );
  const emittedStatements = scope.result;
  const first = emittedStatements.find(pair => pair.emitted !== "");
  if (first && hoisted?.length) emittedStatements.unshift({ statement: first.statement, emitted: hoisted.join("\n") });
  const temps = scope.temps;
  if (temps.length === 0) {
    return emittedStatements;
  }
  const declarationStatement: VarStatement = new VarStatement("let", new Identifier(temps[0] ?? "$$temp_0"), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, temps.map((name) => new VarDeclarator(new Identifier(name))));
  return [
    {
      statement: declarationStatement,
      emitted: optionalAssignmentDeclaration(temps)
    },
    ...emittedStatements
  ];
}
