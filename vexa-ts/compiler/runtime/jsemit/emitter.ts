import { ArrayHole, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BigIntLiteral, BinaryExpression, BindingHole, BlockStatement, BooleanLiteral, CallExpression, ChainExpression, CharacterLiteral, ClassExpression, ClassFieldMember, ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement, CommaExpression, compoundAssignmentBinaryOperator, ConditionalExpression, DoWhileStatement, EnumStatement, ExportStatement, Expr, ExprStatement, FloatLiteral, ForStatement, FunctionExpression, FunctionParameter, FunctionStatement, Identifier, IfStatement, ImportStatement, InterfaceMember, InterfaceMethodMember, InterfacePropertyMember, InterfaceStatement, IntLiteral, isOptionalChain, JsxAttribute, JsxAttributeLike, JsxChild, JsxElement, JsxExpressionContainer, JsxFragment, JsxSpreadAttribute, JsxText, LabeledStatement, LongLiteral, MatcherBindingPattern, MemberExpression, NamedArgument, NamespaceStatement, NewExpression, NodeKind, NonNullExpression, ObjectBindingPattern, ObjectLiteral, ObjectProperty, ObjectSpreadProperty, OverloadableOperator, Program, PropertyReferenceExpression, RangeExpression, RegExpLiteral, ReturnStatement, SatisfiesExpression, SpreadExpression, Statement, StringLiteral, SwitchStatement, ThrowStatement, TryStatement, UnaryExpression, UpdateExpression, VarDeclarator, VarStatement, WhileStatement, WithStatement } from "compiler/syntax/ast";
import type { BindingElement, BindingName, Node } from "compiler/syntax/ast";
import { ClassInitBlock } from "compiler/syntax/ast";
import { ArrayComprehension } from "compiler/syntax/ast";



import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import {
  ArrayType,
  BuiltinType,
  FunctionType,
  LiteralType,
  NamedType,
  ObjectType,
  TupleType,
  UNKNOWN_TYPE,
  isUnknownType,
  type AnalysisType,
  typeToString
} from "compiler/analysis/types";
import type { ReceiverLambdaInfo } from "compiler/analysis/model";
import { primitiveMatcherKind } from "compiler/analysis/matcherPatterns";
import { removeNullishFromType } from "compiler/analysis/typeOperations";
import { parseObjectTypeAnnotation } from "compiler/analysis/typeNames";

import type { ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import { containsIdentifier, someInFunction, unusedIdentifierName, unwrapExportedDeclaration, walkAst } from "compiler/syntax/traversal";
import {
  emitCommonJsExportStatement,
  emitCommonJsImportStatement,
  type CommonJsRuntimeExportBinding
} from "../jsmodule/commonJsEmitter";
import { operatorBaseRuntimeName, operatorMethodRuntimeName, sanitizeManglePart } from "./operatorNames";
import legacyDecoratorRuntime from "../legacy-decorator-runtime.txt?text";
import decoratorRuntime from "../decorator-runtime.txt?text";
import { classDecorators, legacyDecorators, type ClassDecorators, type DecoratorOptions, decoratorOptions } from "./decorators";
import foreignLibraryRuntime from "../foreign-library-runtime.txt?text";
import hostIntrinsicExpressions from "../host-intrinsics.json";
import { foreignDenoType, foreignLibraryForClass, foreignReturnDefinition, foreignSymbolName } from "./foreignLibrary";
import { foreignStructForClass, isForeignStructClass } from "./foreignStruct";

type Assoc = "left" | "right";

// Rewrite source-language import paths so the emitted JS resolves correctly:
// .vx → .js, .ts/.tsx → .js, .mts → .mjs (only for relative paths).
// Only applied when activeState.rewriteImportExtensions is true (vexa build).
function rewriteImportPath(path: string): string {
  if (!activeState.rewriteImportExtensions) return path;
  if (!path.startsWith("./") && !path.startsWith("../")) return path;
  return path.replace(/\.(vx|ts|tsx)$/, ".js").replace(/\.mts$/, ".mjs");
}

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

interface RuntimeEnumInfo {
  memberNames: Set<string>;
  rawValues: Array<string | number>;
}

interface JavaScriptImplementationInfo {
  template: string;
  parameters: FunctionParameter[];
}

interface RuntimeVariableDelegateInfo {
  backingName: string;
  kind: "function" | "tupleFunction" | "tupleValue" | "objectValue" | "unknownTuple";
}

// Configurable factories used to lower embedded XML/JSX. They default to the
// classic React runtime but can be overridden per emission (e.g. `h` /
// `Fragment` for Preact, or a custom `jsx`/`jsxFragmentFactory`).
export const DEFAULT_JSX_FACTORY = "React.createElement";
export const DEFAULT_JSX_FRAGMENT_FACTORY = "React.Fragment";

// activeExtensionThis / activeExtensionReceiverTypeName are saved/restored
// locally within each extension method emission and intentionally live
// outside ActiveEmitState (they are not a top-level call context).
let activeExtensionThis = false;
let activeExtensionReceiverTypeName: string | null = null;
let activeLambdaReceiverExpression: string | null = null;
let activeLambdaReceiverLabels: ReadonlyMap<string, string> = new Map();

// All other per-emission emitter state lives in this single state object:
// emitProgramStatementPairs swaps in a fresh object and restores the previous
// one with a single assignment, so a save/restore pair can never miss a field,
// and scoped overrides replace the whole object (`activeState = { ...activeState,
// field }`) instead of mutating it in place.
interface ActiveEmitState {
  programOverloads: Map<string, RuntimeOverloadInfo[]>;
  operators: Map<string, RuntimeOperatorInfo[]>;
  extensionMethods: Map<string, RuntimeExtensionMethodInfo[]>;
  extensionProperties: Map<string, string>;
  extensionPropertySetters: Map<string, string>;
  classNames: Set<string>;
  foreignStructNames: Set<string>;
  interfaceNames: Set<string>;
  interfaceMembers: Map<string, InterfaceStatement["members"]>;
  constructableOnlyNames: Set<string>;
  runtimeConstructorNames: Set<string>;
  moduleObjectNames: Set<string>;
  /**
   * Parameter names (in declaration order) keyed by callable name (top-level
   * functions and class constructors), used to reorder named call arguments
   * (`fetch(url: ...)`) into the callee's positional parameter order.
   */
  parameterNames: Map<string, string[]>;
  javaScriptImplementations: Map<string, JavaScriptImplementationInfo>;
  /** Source-name to final JavaScript-name overrides declared via `@JsName("...")`. */
  jsNames: Map<string, string>;
  variableDelegateDeclarations: ReadonlyMap<Node, RuntimeVariableDelegateInfo>;
  variableDelegates: Map<string, RuntimeVariableDelegateInfo>;
  enumInfos: Map<string, RuntimeEnumInfo>;
  importedExtensionRuntimeNames: Map<string, string[]>;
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
  sourceLanguage: "vexa" | "typescript";
  moduleFormat: "esm" | "commonjs";
  rewriteImportExtensions: boolean;
  jsxFactory: string;
  jsxFragmentFactory: string;
  generatedSymbolCounter: number;
  decorators: DecoratorOptions & { root?: Program; helper?: string; emitted?: boolean };
  optionalAssignmentTempScopes: string[][];
  pipeTopic?: string | undefined;
}

function createEmptyEmitState(): ActiveEmitState {
  return {
    programOverloads: new Map(),
    operators: new Map(),
    extensionMethods: new Map(),
    extensionProperties: new Map(),
    extensionPropertySetters: new Map(),
    classNames: new Set(),
    foreignStructNames: new Set(),
    interfaceNames: new Set(),
    interfaceMembers: new Map(),
    constructableOnlyNames: new Set(),
    runtimeConstructorNames: new Set(),
    moduleObjectNames: new Set(),
    parameterNames: new Map(),
    javaScriptImplementations: new Map(),
    jsNames: new Map(),
    variableDelegateDeclarations: new Map(),
    variableDelegates: new Map(),
    enumInfos: new Map(),
    importedExtensionRuntimeNames: new Map(),
    implicitReceiverIdentifiers: new Set(),
    staticImplicitReceiverIdentifiers: new Map(),
    implicitReceiverExtensionIdentifiers: new Map(),
    receiverLambdas: new Map(),
    expressionTypes: undefined,
    autoAwaitExpressions: new Set(),
    asyncForStatements: new Set(),
    sourceLanguage: "vexa",
    moduleFormat: "esm",
    rewriteImportExtensions: false,
    jsxFactory: DEFAULT_JSX_FACTORY,
    jsxFragmentFactory: DEFAULT_JSX_FRAGMENT_FACTORY,
    generatedSymbolCounter: 0,
    decorators: {},
    optionalAssignmentTempScopes: []
  };
}

let activeState: ActiveEmitState = createEmptyEmitState();

const PREC_COMMA = 1;
const PREC_ASSIGNMENT = 2;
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
const PREC_MEMBER = 17;
const PREC_PRIMARY = 18;

export interface EmitOptions extends DecoratorOptions {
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

function asyncEmitPrefix(asyncValue?: boolean, syncValue?: boolean): string {
  return asyncValue === true || syncValue === true ? "async " : "";
}

function isAutoAwaited(expression: Expr): boolean {
  return activeState.autoAwaitExpressions.has(expression as unknown as Node);
}

function normalizeVarKind(kind: string): "let" | "var" | "const" {
  if (kind === "val") {
    return "const";
  }
  if (kind === "const" || kind === "var") {
    return kind;
  }
  return "let";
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

function maybeWrap(text: string, shouldWrap: boolean): string {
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

function overloadSuffix(parameters: FunctionParameter[]): string {
  const visibleParameters = parameters.filter((parameter) => parameter.thisParameter !== true);
  return visibleParameters.map((parameter) =>
    sanitizeManglePart(`${parameter.rest ? "rest " : ""}${parameterTypeName(parameter)}`)
  ).join("$$") || "void";
}

function overloadedFunctionName(name: string, parameters: FunctionParameter[]): string {
  return `${name}$$${overloadSuffix(parameters)}`;
}

function overloadedFunctionNameFromParameterTypes(name: string, parameterTypes: readonly string[]): string {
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

function resolveOverloadedFunctionCall(call: CallExpression): string | null {
  if (!(call.callee instanceof Identifier)) {
    return null;
  }
  const name = (call.callee as Identifier).name;
  const overloads = activeState.programOverloads.get(name);
  if (!overloads || overloads.length <= 1) {
    return null;
  }
  const argumentTypes = call.args.map((argument) => typeMangleName(activeState.expressionTypes?.get(argument as unknown as Node)));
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function emitJavaScriptImplementationCall(call: CallExpression): string | null {
  if (call.optional === true || !(call.callee instanceof Identifier)) {
    return null;
  }
  const implementation = activeState.javaScriptImplementations.get((call.callee as Identifier).name);
  if (!implementation) {
    return null;
  }

  let emitted = implementation.template;
  const parameters = implementation.parameters.filter((parameter) => parameter.thisParameter !== true);
  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = parameters[index]!;
    if (!(parameter.name instanceof Identifier)) {
      continue;
    }
    const argument = call.args[index] ?? parameter.defaultValue;
    const replacement = argument ? `(${emitListElement(argument)})` : "undefined";
    emitted = emitted.replace(new RegExp(`\\b${escapeRegExp(parameter.name.name)}\\b`, "g"), replacement);
  }
  return emitted;
}

function resolveOperatorMethodForArguments(
  receiver: Expr,
  operator: OverloadableOperator,
  argumentExpressions: readonly Expr[]
): RuntimeOperatorInfo | null {
  const leftType = activeState.expressionTypes?.get(receiver as unknown as Node);
  if (!(leftType instanceof NamedType)) {
    return null;
  }
  const operators = activeState.operators.get(leftType.name)?.filter((candidate) => candidate.operator === operator);
  if (!operators || operators.length === 0) {
    return null;
  }
  const argumentTypes = argumentExpressions.map((argument) => typeMangleName(activeState.expressionTypes?.get(argument as unknown as Node)));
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

function resolveOperatorMethod(binary: BinaryExpression): RuntimeOperatorInfo | null {
  return resolveOperatorMethodForArguments(binary.left, binary.operator, [binary.right]);
}

function emitOperatorMethodCall(method: RuntimeOperatorInfo, leftText: string, rightText: string): string {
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
  binary: BinaryExpression,
  leftText: string,
  rightText: string
): string | null {
  if (!DERIVABLE_COMPARISON_OPERATORS.has(binary.operator)) {
    return null;
  }
  const spaceship = resolveOperatorMethodForArguments(binary.left, "<=>", [binary.right]);
  if (spaceship) {
    return `(${emitOperatorMethodCall(spaceship, leftText, rightText)} ${binary.operator} 0)`;
  }
  if (binary.operator === "!=") {
    const equals = resolveOperatorMethodForArguments(binary.left, "==", [binary.right]);
    if (equals) {
      return `!(${emitOperatorMethodCall(equals, leftText, rightText)})`;
    }
  }
  return null;
}

function resolveUnaryOperatorMethod(unary: UnaryExpression): RuntimeOperatorInfo | null {
  if (unary.operator !== "+" && unary.operator !== "-") {
    return null;
  }
  const argumentType = activeState.expressionTypes?.get(unary.argument as unknown as Node);
  if (!(argumentType instanceof NamedType)) {
    return null;
  }
  const operators = activeState.operators.get(argumentType.name)?.filter((candidate) =>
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

function universalExtensionMethods(): RuntimeExtensionMethodInfo[] {
  const methods: RuntimeExtensionMethodInfo[] = [];
  for (const candidates of activeState.extensionMethods.values()) {
    for (const candidate of candidates) {
      if (candidate.universal === true) methods.push(candidate);
    }
  }
  return methods;
}

function resolveExtensionMethodCall(call: CallExpression): string | null {
  if (call.optional === true || !(call.callee instanceof MemberExpression)) {
    return null;
  }
  const member = call.callee as MemberExpression;
  if (member.computed || !(member.property instanceof Identifier)) {
    return null;
  }
  const objectType = activeState.expressionTypes?.get(member.object) ?? UNKNOWN_TYPE;
  const receiverType = extensionReceiverTypeName(
    member.optional || member.nonNullAsserted ? removeNullishFromType(objectType) : objectType
  );
  if (!receiverType) {
    return null;
  }
  const methodName = (member.property as Identifier).name;
  const resolvedReceiver = activeState.implicitReceiverExtensionIdentifiers.get(member.property);
  const methods = [
    ...(activeState.extensionMethods.get(resolvedReceiver ?? receiverType) ?? []),
    ...(resolvedReceiver
      ? universalExtensionMethods()
      : [])
  ].filter((candidate) => candidate.name === methodName);
  if (!methods || methods.length === 0) {
    if (!resolvedReceiver) return null;
    const argumentTypes = call.args.map((argument) => typeMangleName(activeState.expressionTypes?.get(argument as unknown as Node)));
    return resolveImportedExtensionMethodName(methodName, argumentTypes);
  }
  const argumentTypes = call.args.map((argument) => typeMangleName(activeState.expressionTypes?.get(argument as unknown as Node)));
  let available: RuntimeExtensionMethodInfo | null = null;
  for (const candidate of methods) {
    if (!runtimeExtensionMethodHasBody(candidate)) continue;
    if (available === null) available = candidate;
    if (isOverloadMatch(candidate, argumentTypes)) return runtimeExtensionMethodName(candidate);
  }
  if (available) return runtimeExtensionMethodName(available);
  return resolvedReceiver ? resolveImportedExtensionMethodName(methodName, argumentTypes) : null;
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

function resolveImportedExtensionMethodName(methodName: string, argumentTypes: Array<string | null>): string | null {
  const methods = activeState.importedExtensionRuntimeNames.get(methodName);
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

function emitTypedIntegerBinary(binary: BinaryExpression, leftText: string, rightText: string): string | null {
  const expressionType = activeState.expressionTypes?.get(binary as unknown as Node);
  const leftType = activeState.expressionTypes?.get(binary.left as unknown as Node);
  const rightType = activeState.expressionTypes?.get(binary.right as unknown as Node);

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

function operatorMethodName(operator: OverloadableOperator, parameters: FunctionParameter[]): string {
  return operatorMethodRuntimeName(operator, parameters);
}

/**
 * Runtime name for an extension member (method or operator). The receiver type
 * is mangled at the front so the name is self-describing, e.g.
 * `fun Point.operator+(other: Point)` becomes `Point$$operator$plus$$Point`.
 */
function extensionMethodRuntimeName(receiverType: string, baseName: string, parameters: FunctionParameter[]): string {
  return `${sanitizeManglePart(receiverType)}$$${overloadedFunctionName(baseName, parameters)}`;
}

/**
 * Detects an imported operator-overload binding such as `operator+`. These are
 * synthesized names whose suffix is an operator symbol rather than an
 * identifier character, so they can never collide with a regular function named
 * `operatorFoo`.
 */
function isOperatorImportName(name: string): boolean {
  return /^operator[^A-Za-z0-9_]/.test(name);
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

function resolveJsName(name: string): string {
  return activeState.jsNames.get(name) ?? name;
}

function extensionPropertyRuntimeName(receiverType: string, propertyName: string): string {
  return `${sanitizeManglePart(receiverType)}$$${sanitizeManglePart(propertyName)}`;
}

function extensionPropertySetterRuntimeName(receiverType: string, propertyName: string): string {
  return `${extensionPropertyRuntimeName(receiverType, propertyName)}$set`;
}

function importedExtensionRuntimeNames(importedName: string): string[] {
  return activeState.importedExtensionRuntimeNames.get(importedName) ?? [];
}

function importedOverloadRuntimeNames(importedName: string, localName: string): string[] {
  const overloads = activeState.programOverloads.get(importedName);
  if (!overloads || overloads.length <= 1) {
    return [];
  }
  return overloads
    .filter((overload) => overload.hasBody)
    .map((overload) => {
      if (localName === importedName) {
        return overload.emittedName;
      }
      const localRuntimeName = overloadedFunctionNameFromParameterTypes(localName, overload.parameterTypes);
      return `${overload.emittedName} as ${localRuntimeName}`;
    });
}

function emitIdentifier(identifier: Identifier): string {
  if (identifier.name === "%" && activeState.pipeTopic) return activeState.pipeTopic;
  const delegate = activeState.variableDelegates.get(identifier.name);
  if (delegate) {
    return emitVariableDelegateRead(delegate);
  }
  if (activeExtensionThis && !activeLambdaReceiverExpression && identifier.name === "this") {
    return "$this";
  }
  if (identifier.name === "this" && activeLambdaReceiverExpression) {
    return identifier.receiverLabel
      ? activeLambdaReceiverLabels.get(identifier.receiverLabel) ?? activeLambdaReceiverExpression
      : activeLambdaReceiverExpression;
  }
  const staticClassName = activeState.staticImplicitReceiverIdentifiers.get(identifier);
  if (staticClassName) {
    return `${staticClassName}.${identifier.name}`;
  }
  if (activeState.implicitReceiverIdentifiers.has(identifier)) {
    return `${activeLambdaReceiverExpression ?? (activeExtensionThis ? "$this" : "this")}.${identifier.name}`;
  }
  const extensionReceiver = activeState.implicitReceiverExtensionIdentifiers.get(identifier);
  if (extensionReceiver && activeState.extensionProperties.has(identifier.name)) {
    const receiver = activeLambdaReceiverExpression ?? (activeExtensionThis ? "$this" : "this");
    return `${extensionPropertyRuntimeName(extensionReceiver, identifier.name)}(${receiver})`;
  }
  return resolveJsName(identifier.name);
}

function withVariableDelegateShadows<T>(names: readonly string[], emit: () => T): T {
  if (names.length === 0) {
    return emit();
  }
  const previous = activeState;
  const variableDelegates = new Map(previous.variableDelegates);
  for (const name of names) {
    variableDelegates.delete(name);
  }
  activeState = { ...previous, variableDelegates };
  try {
    return emit();
  } finally {
    activeState = previous;
  }
}

function withVariableDelegateScope<T>(statements: readonly Statement[], emit: () => T): T {
  const previous = activeState;
  const variableDelegates = new Map(previous.variableDelegates);

  for (const rawStatement of statements) {
    const statement = unwrapExportedDeclaration(rawStatement) ?? rawStatement;
    if (statement instanceof VarStatement) {
      const declarations = statement.declarations && statement.declarations.length > 0
        ? statement.declarations
        : [new VarDeclarator(statement.name, undefined, statement.initializer, statement.delegate)];
      for (const declaration of declarations) {
        const names = bindingIdentifiers(declaration.name).map((identifier) => identifier.name);
        for (const name of names) {
          variableDelegates.delete(name);
        }
        if (!declaration.delegate || !(declaration.name instanceof Identifier)) {
          continue;
        }
        const delegate = previous.variableDelegateDeclarations.get(declaration.delegate as unknown as Node);
        if (delegate) {
          variableDelegates.set(declaration.name.name, delegate);
        }
      }
      continue;
    }

    if (
      statement instanceof FunctionStatement ||
      statement instanceof ClassStatement ||
      statement instanceof EnumStatement
    ) {
      variableDelegates.delete(statement.name.name);
    }
  }

  activeState = { ...previous, variableDelegates };
  try {
    return emit();
  } finally {
    activeState = previous;
  }
}

function functionParameterBindingNames(parameters: FunctionParameter[]): string[] {
  return parameters.flatMap((parameter) => bindingIdentifiers(parameter.name).map((identifier) => identifier.name));
}

function variableDelegateBackingName(name: string): string {
  return `__$delegate_${resolveJsName(name)}`;
}

function classHasValueDelegateMember(statement: ClassStatement): boolean {
  return statement.members.some(
    (member) => member instanceof ClassMethodMember
      && member.accessorKind === "get"
      && member.name.name === "value"
  );
}

function variableDelegateKind(
  type: AnalysisType | undefined,
  valueDelegateClassNames: ReadonlySet<string>
): RuntimeVariableDelegateInfo["kind"] {
  if (type instanceof FunctionType) {
    return "function";
  }
  if (type instanceof NamedType && type.name === "Property" && (type.typeArguments?.length ?? 0) === 1) {
    return "objectValue";
  }
  if (type instanceof TupleType) {
    const first = type.elements[0];
    if (first instanceof FunctionType) {
      return "tupleFunction";
    }
    return "tupleValue";
  }
  if (type instanceof ObjectType && type.properties.has("value")) {
    return "objectValue";
  }
  if (type instanceof NamedType && valueDelegateClassNames.has(type.name)) {
    return "objectValue";
  }
  return "unknownTuple";
}

function collectVariableDelegateDeclarations(
  program: Program,
  expressionTypes: ReadonlyMap<Node, AnalysisType> | undefined,
  valueDelegateClassNames: ReadonlySet<string>
): Map<Node, RuntimeVariableDelegateInfo> {
  const delegates = new Map<Node, RuntimeVariableDelegateInfo>();
  walkAst(program, (node) => {
    if (!(node instanceof VarStatement)) return;
    const statement: VarStatement = node;
    const declarations = statement.declarations && statement.declarations.length > 0
      ? statement.declarations
      : [new VarDeclarator(statement.name, undefined, undefined, statement.delegate)];
    for (const declaration of declarations) {
      const declarationName = declaration.name;
      if (!declaration.delegate || !(declarationName instanceof Identifier)) {
        continue;
      }
      const identifierName: Identifier = declarationName;
      const sourceName = identifierName.name;
      delegates.set(declaration.delegate as unknown as Node, {
        backingName: variableDelegateBackingName(sourceName),
        kind: variableDelegateKind(
          expressionTypes?.get(declaration.delegate as unknown as Node),
          valueDelegateClassNames
        )
      });
    }
  });
  return delegates;
}

function emitVariableDelegateRead(delegate: RuntimeVariableDelegateInfo): string {
  switch (delegate.kind) {
    case "function":
      return `${delegate.backingName}()`;
    case "tupleFunction":
      return `${delegate.backingName}[0]()`;
    case "objectValue":
      return `${delegate.backingName}.value`;
    case "tupleValue":
    case "unknownTuple":
      return `${delegate.backingName}[0]`;
  }
}

function emitVariableDelegateWrite(delegate: RuntimeVariableDelegateInfo, valueText: string): string {
  switch (delegate.kind) {
    case "objectValue":
      return `${delegate.backingName}.value = ${valueText}`;
    case "function":
      return `${delegate.backingName}(${valueText})`;
    case "tupleFunction":
    case "tupleValue":
    case "unknownTuple":
      return `${delegate.backingName}[1](${valueText})`;
  }
}

function emitPropertyReferenceExpression(propertyReference: PropertyReferenceExpression): string {
  const receiverName = nextGeneratedSymbol("$$propertyReceiver");
  const receiverText = emitExpression(propertyReference.object, PREC_ASSIGNMENT, "right");
  const propertyName = propertyReference.property.name;
  return `((${receiverName}) => ({name: ${JSON.stringify(propertyName)}, get value() { return ${receiverName}.${propertyName}; }, set value(__$propertyValue) { ${receiverName}.${propertyName} = __$propertyValue; }}))(${receiverText})`;
}

function variableDelegateForTarget(target: Expr): RuntimeVariableDelegateInfo | null {
  if (!(target instanceof Identifier)) {
    return null;
  }
  return activeState.variableDelegates.get((target as Identifier).name) ?? null;
}

function emitVariableDelegateAssignment(assignment: AssignmentExpression): string | null {
  const delegate = variableDelegateForTarget(assignment.left);
  if (!delegate) {
    return null;
  }
  if (assignment.operator === "=") {
    return emitVariableDelegateWrite(delegate, emitExpression(assignment.right, PREC_ASSIGNMENT, "right"));
  }
  const operator = compoundAssignmentBinaryOperator(assignment.operator);
  if (!operator) {
    return null;
  }
  const valueText = `${emitVariableDelegateRead(delegate)} ${operator} ${emitExpression(assignment.right, PREC_ASSIGNMENT, "right")}`;
  return emitVariableDelegateWrite(delegate, valueText);
}

function extensionPropertyReceiverType(member: MemberExpression, properties: ReadonlyMap<string, string>): string | null {
  if (member.computed || !(member.property instanceof Identifier)) return null;
  const receiverType = properties.get(member.property.name);
  if (!receiverType) return null;
  // A property name can be shared by extensions on unrelated types.
  const resolved = activeState.implicitReceiverExtensionIdentifiers.get(member.property);
  if (resolved) return resolved;
  const type = activeState.expressionTypes?.get(member.object);
  const objectType = type && (member.optional || member.nonNullAsserted) ? removeNullishFromType(type) : type;
  return receiverTypeMatches(receiverType, objectType, { allowUntyped: true }) ? receiverType : null;
}

// Keep right operands in their original lexical scope, including await and yield.
function withAssignmentTemps(emit: () => string): string {
  if (activeState.optionalAssignmentTempScopes.length > 0) return emit();
  const scope = withOptionalAssignmentTempScope(emit);
  return `(() => { ${emitOptionalAssignmentTempDeclaration(scope.temps)} return ${scope.result}; })()`;
}

// A compound write reads through the original reference before evaluating its RHS.
function emitIntegerWrite(target: Expr, operator: string | null, operand?: Expr, prefix = false): string | null {
  if (!operator || operator === "&&" || operator === "||" || operator === "??" || operator === ">>>") return null;
  const left = runtimeOperand(target);
  const intOperands = (operator === "+" || operator === "-" || operator === "/" || operator === "*") &&
    isBuiltinTypeNamed(activeState.expressionTypes?.get(left), "int") &&
    (!operand || isBuiltinTypeNamed(activeState.expressionTypes?.get(operand), "int"));
  if (!intOperands && !isLongExpression(left)) return null;

  const write = (target: string): string => {
    const value = operand ? emitListElement(operand) : (intOperands ? "1" : "1n");
    const right = !operand || operator === "*" && intOperands ? value : `(${value})`;
    const operation = (value: string): string => intOperands
      ? intOperation(value, operator, right)
      : `BigInt.asIntN(64, ${value} ${operator} ${right})`;
    if (operand) return `${target} = ${operation(target)}`;
    if (prefix) return `(${target} = ${operation(target)})`;
    const previous = reserveOptionalAssignmentTemp();
    return `(${previous} = ${target}, ${target} = ${operation(previous)}, ${previous})`;
  };
  if (left instanceof Identifier) {
    const name = emitExpression(left);
    return !operand && !prefix ? withAssignmentTemps(() => write(name)) : write(name);
  }
  return left instanceof MemberExpression ? emitMemberWrite(left, write) : null;
}

function emitMemberWrite(left: MemberExpression, write: (reference: string) => string): string {
  return withAssignmentTemps(() => {
    const isSuper = left.object instanceof Identifier && left.object.name === "super";
    const receiver = isSuper ? "super" : reserveOptionalAssignmentTemp();
    const init = isSuper ? "" : `${receiver} = ${emitListElement(left.object)}, `;
    if (!left.computed && left.property instanceof Identifier) {
      return `(${init}${write(receiver + "." + left.property.name)})`;
    }
    const key = reserveOptionalAssignmentTemp();
    return `(${init}${key} = ${emitListElement(left.property)}, ${write(receiver + "[" + key + "]")})`;
  });
}

function emitExtensionPropertyWrite(write: AssignmentExpression | UpdateExpression, discarded: boolean): string | null {
  if (activeState.extensionPropertySetters.size === 0) return null;
  const target = write instanceof AssignmentExpression ? write.left : write.argument;
  let receiverType: string;
  let property: string;
  let object: string;
  let optional = false;
  if (target instanceof Identifier) {
    const implicit = activeState.implicitReceiverExtensionIdentifiers.get(target);
    if (!implicit || !activeState.extensionPropertySetters.has(target.name)) return null;
    receiverType = implicit;
    property = target.name;
    object = activeLambdaReceiverExpression ?? (activeExtensionThis ? "$this" : "this");
  } else if (target instanceof MemberExpression && target.property instanceof Identifier) {
    const explicit = extensionPropertyReceiverType(target, activeState.extensionPropertySetters);
    if (!explicit) return null;
    receiverType = explicit;
    property = target.property.name;
    object = emitExpression(target.object, PREC_MEMBER, "left");
    optional = isOptionalChain(target);
  } else {
    return null;
  }
  const setter = extensionPropertySetterRuntimeName(receiverType, property);
  if (write instanceof AssignmentExpression && write.operator === "=" && discarded && !optional) {
    return `${setter}(${object}, ${emitExpression(write.right, PREC_ASSIGNMENT, "right")})`;
  }

  return withAssignmentTemps(() => {
    const receiver = reserveOptionalAssignmentTemp();
    const value = reserveOptionalAssignmentTemp();
    const getter = extensionPropertyRuntimeName(receiverType, property);
    const read = `${value} = ${getter}(${receiver}), `;
    const store = (expression: string): string => `(${setter}(${receiver}, ${expression}), ${value})`;
    let body: string;
    if (write instanceof UpdateExpression) {
      const result = write.prefix ? value : reserveOptionalAssignmentTemp();
      const update = write.prefix ? `${write.operator}${value}` : `${result} = ${value}${write.operator}`;
      body = `(${read}${update}, ${setter}(${receiver}, ${value}), ${result})`;
    } else {
      const operator = write.operator;
      const right = emitExpression(write.right, PREC_ASSIGNMENT, "right");
      if (operator === "=") {
        body = store(`${value} = ${right}`);
      } else if (operator === "&&=" || operator === "||=" || operator === "??=") {
        body = `(${read}${value} ${operator.slice(0, -1)} ${store(`${value} = ${right}`)})`;
      } else {
        const binary = compoundAssignmentBinaryOperator(operator);
        const method = binary && resolveOperatorMethodForArguments(target, binary, [write.right]);
        const updated = method
          ? `${value} = ${emitOperatorMethodCall(method, value, right)}`
          : `${value} ${operator} ${right}`;
        body = `(${read}${store(updated)})`;
      }
    }
    const result = optional ? `${receiver} == null ? undefined : ${body}` : body;
    return `(${receiver} = ${object}, ${result})`;
  });
}

function computedMemberIndexArguments(member: MemberExpression): Expr[] {
  return member.property instanceof CommaExpression
    ? (member.property as CommaExpression).expressions
    : [member.property];
}

function emitIndexOperatorAssignment(assignment: AssignmentExpression): string | null {
  if (assignment.operator !== "=" || !(assignment.left instanceof MemberExpression)) {
    return null;
  }
  const member = assignment.left as MemberExpression;
  if (!member.computed || member.optional === true) {
    return null;
  }
  const indexArguments = computedMemberIndexArguments(member);
  const operatorMethod = resolveOperatorMethodForArguments(member.object, "[]=", [assignment.right, ...indexArguments]);
  if (!operatorMethod) {
    return null;
  }
  const objectText = emitExpression(member.object, PREC_MEMBER, "left");
  const valueText = emitExpression(assignment.right, PREC_ASSIGNMENT, "right");
  const argumentTexts = [valueText, ...indexArguments.map((argument) => emitExpression(argument, PREC_ASSIGNMENT, "right"))];
  return operatorMethod.extension
    ? `${operatorMethod.emittedName}(${objectText}, ${argumentTexts.join(", ")})`
    : `${objectText}.${operatorMethod.emittedName}(${argumentTexts.join(", ")})`;
}

function emitOverloadedCompoundAssignment(assignment: AssignmentExpression): string | null {
  if (isOptionalChain(assignment.left)) {
    return null;
  }
  const operator = compoundAssignmentBinaryOperator(assignment.operator);
  if (!operator) {
    return null;
  }
  const operatorMethod = resolveOperatorMethodForArguments(assignment.left, operator, [assignment.right]);
  if (!operatorMethod) {
    return null;
  }

  const write = (target: string): string =>
    `${target} = ${emitOperatorMethodCall(operatorMethod, target, emitListElement(assignment.right))}`;
  const left = runtimeOperand(assignment.left);
  if (left instanceof MemberExpression && (left.computed || !(left.object instanceof Identifier))) {
    return emitMemberWrite(left, write);
  }
  return write(emitExpression(assignment.left, PREC_ASSIGNMENT, "left"));
}

function isConstructableCallee(expression: Expr): boolean {
  if (expression instanceof Identifier) {
    const name = (expression as Identifier).name;
    return activeState.classNames.has(name) || activeState.constructableOnlyNames.has(name);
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
  return activeState.moduleObjectNames.has(receiverName)
    && (activeState.classNames.has(memberName) || activeState.constructableOnlyNames.has(memberName));
}

function emitOptionalAssignmentTarget(assignment: AssignmentExpression): string | null {
  if (!(assignment.left instanceof MemberExpression) || !isOptionalChain(assignment.left)) {
    return null;
  }

  const target = assignment.left as MemberExpression;
  const tempName = reserveOptionalAssignmentTemp();
  const receiverText = emitExpression(target.object, PREC_ASSIGNMENT, "left");
  const normalizedTarget: MemberExpression = {
    ...target,
    object: new Identifier(tempName),
    optional: false,
    nonNullAsserted: false
  };
  const targetText = emitExpression(normalizedTarget, PREC_ASSIGNMENT, "left");
  const rightText = emitExpression(assignment.right, PREC_ASSIGNMENT, "right");
  const assignmentText = `${tempName} != null ? ${targetText} ${assignment.operator} ${rightText} : undefined`;
  if (activeState.optionalAssignmentTempScopes.length > 0) {
    return `(${tempName} = ${receiverText}, ${assignmentText})`;
  }
  return `(() => { const ${tempName} = ${receiverText}; return ${assignmentText}; })()`;
}

function emitVariableDelegateUpdate(update: UpdateExpression): string | null {
  const delegate = variableDelegateForTarget(update.argument);
  if (!delegate) {
    return null;
  }
  const operator = update.operator === "++" ? "+" : "-";
  return emitVariableDelegateWrite(delegate, `${emitVariableDelegateRead(delegate)} ${operator} 1`);
}

function eraseTypeArguments(typeName: string): string {
  const ltIndex = typeName.indexOf("<");
  if (ltIndex < 0) {
    return typeName;
  }
  return typeName.slice(0, ltIndex).trim();
}

function isLongExpression(expression: Expr): boolean {
  const type = activeState.expressionTypes?.get(expression as unknown as Node);
  return type instanceof BuiltinType && type.name === "long";
}

function wrapLongExpressionIfNeeded(expression: Expr, text: string): string {
  if (!isLongExpression(expression)) {
    return text;
  }
  return `BigInt.asIntN(64, ${text})`;
}

function emitListElement(expression: Expr): string {
  if (expression instanceof ArrayHole) {
    return "";
  }
  if (expression instanceof NamedArgument) {
    return emitListElement((expression as NamedArgument).value);
  }
  const text = emitExpression(expression);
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

function emitChainOperation(operation: Expr, receiver: Expr, replacement: Identifier): string {
  if (operation instanceof CallExpression) {
    const call = operation as CallExpression;
    if (call.callee instanceof MemberExpression) {
      const member = call.callee as MemberExpression;
      if (member.object === receiver) {
        const extensionMethodName = resolveExtensionMethodCall(call);
        if (extensionMethodName) {
          const callArguments = [
            ...emitCallArgumentTexts(call.callee, call.args)
          ];
          return emitExtensionMethodCall(
            extensionMethodName,
            emitExpression(replacement as Expr, PREC_MEMBER, "left"),
            callArguments,
            member.optional === true
          );
        }
      }
    }
  }
  return emitExpression(replaceChainReceiver(operation, receiver, replacement));
}

function emitExtensionMethodCall(
  methodName: string,
  receiverText: string,
  argumentTexts: string[],
  optional: boolean
): string {
  const invoke = (receiver: string): string => `${methodName}(${[receiver, ...argumentTexts].join(", ")})`;
  if (!optional) return invoke(receiverText);
  return withAssignmentTemps(() => {
    const receiver = reserveOptionalAssignmentTemp();
    return `(${receiver} = ${receiverText}, ${receiver} == null ? undefined : ${invoke(receiver)})`;
  });
}

function emitPipeline(pipe: BinaryExpression): string {
  const input = emitExpression(pipe.left, PREC_ASSIGNMENT);
  const outer = activeState.pipeTopic;
  // Keep suspension points in their original function. Otherwise a parameter
  // gives closures a fresh, immutable topic for every evaluation.
  const suspends = someInFunction(pipe.right, node =>
    node instanceof UnaryExpression && (node.operator === "await" || node.operator === "yield" || node.operator === "yield*")
    || activeState.autoAwaitExpressions.has(node)
  );
  const root = suspends ? activeState.decorators.root ?? pipe : pipe.right;
  const topic = unusedIdentifierName(root, nextGeneratedSymbol("$$topic"));
  if (suspends) activeState.optionalAssignmentTempScopes.at(-1)?.push(topic);
  activeState.pipeTopic = topic;
  try {
    const body = emitExpression(pipe.right);
    return suspends ? `(${topic} = ${input}, ${body})` : `((${topic}) => (${body}))(${input})`;
  } finally {
    activeState.pipeTopic = outer;
  }
}

function emitChainExpression(chain: ChainExpression): string {
  const tempName = nextGeneratedSymbol("$$chain");
  const tempIdentifier = new Identifier(tempName);
  const receiverText = emitExpression(chain.receiver, PREC_ASSIGNMENT, "right");
  const previousState = activeState;
  const receiverType = activeState.expressionTypes?.get(chain.receiver as unknown as Node);
  if (activeState.expressionTypes && receiverType) {
    activeState = {
      ...activeState,
      expressionTypes: new Map(activeState.expressionTypes).set(tempIdentifier as unknown as Node, receiverType)
    };
  }
  try {
    const operations = chain.operations
      .map((operation) => `${emitChainOperation(operation, chain.receiver, tempIdentifier)};`)
      .join(" ");
    return `((${tempName}) => { ${operations} return ${tempName}; })(${receiverText})`;
  } finally {
    activeState = previousState;
  }
}

function isPlainIdentifierName(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/**
 * Emits embedded XML/JSX using the classic React runtime
 * (`React.createElement` / `React.Fragment`). Intrinsic lowercase tags become
 * string literals; component tags emit their reference expression.
 */
function emitJsxElement(element: JsxElement): string {
  const tag = element.reference ? emitExpression(element.reference) : JSON.stringify(element.tagName);
  const props = emitJsxAttributes(element.attributes);
  const children = emitJsxChildren(element.children);
  return `${activeState.jsxFactory}(${tag}, ${props}${children})`;
}

function emitJsxFragment(fragment: JsxFragment): string {
  const children = emitJsxChildren(fragment.children);
  return `${activeState.jsxFactory}(${activeState.jsxFragmentFactory}, null${children})`;
}

function emitJsxAttributes(attributes: JsxAttributeLike[]): string {
  if (attributes.length === 0) {
    return "null";
  }
  const pieces: string[] = attributes.map((attribute): string => {
    if (attribute instanceof JsxSpreadAttribute) {
      return `...${emitExpression((attribute as JsxSpreadAttribute).expression)}`;
    }
    const jsxAttribute = attribute as JsxAttribute;
    const key = isPlainIdentifierName(jsxAttribute.name) ? jsxAttribute.name : JSON.stringify(jsxAttribute.name);
    if (!jsxAttribute.value) {
      return `${key}: true`;
    }
    if (jsxAttribute.value instanceof StringLiteral) {
      return `${key}: ${JSON.stringify((jsxAttribute.value as StringLiteral).value)}`;
    }
    return `${key}: ${emitExpression((jsxAttribute.value as JsxExpressionContainer).expression)}`;
  });
  return `{ ${pieces.join(", ")} }`;
}

function emitJsxChildren(children: JsxChild[]): string {
  const parts: string[] = [];
  for (const child of children) {
    if (child instanceof JsxText) {
      parts.push(JSON.stringify((child as JsxText).value));
    } else if (child instanceof JsxExpressionContainer) {
      parts.push(emitExpression((child as JsxExpressionContainer).expression));
    } else if (child instanceof JsxElement) {
      parts.push(emitJsxElement(child as JsxElement));
    } else if (child instanceof JsxFragment) {
      parts.push(emitJsxFragment(child as JsxFragment));
    }
  }
  return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

/**
 * Resolves the positional parameter names of a call's callee so named
 * arguments can be reordered. Top-level functions and class constructors come
 * from the collected parameter-name map; any other callable (methods, locals
 * holding a function value) is resolved from its analyzed function type.
 */
function resolveCalleeParameterNames(callee: Expr): string[] | null {
  if (callee instanceof Identifier) {
    const fromDeclarations = activeState.parameterNames.get((callee as Identifier).name);
    if (fromDeclarations) {
      return fromDeclarations;
    }
  }
  const calleeType = activeState.expressionTypes?.get(callee as unknown as Node);
  if (calleeType instanceof FunctionType) {
    const functionType = calleeType as FunctionType;
    const names: string[] = [];
    for (const parameter of functionType.parameters) names.push(parameter.name);
    return names;
  }
  return null;
}

/**
 * Emits a call's argument list, reordering named arguments (`name: value`)
 * into the callee's positional parameter order. Positional arguments fill
 * parameters left to right; named arguments target the parameter sharing their
 * name; unfilled leading slots become `undefined`. When the parameter order
 * cannot be resolved, named argument values are emitted in written order.
 */
function emitCallArgumentTexts(callee: Expr, args: Expr[]): string[] {
  if (!args.some((argument) => argument instanceof NamedArgument)) {
    return args.map((argument) => emitListElement(argument));
  }
  const parameterNames = resolveCalleeParameterNames(callee);
  if (!parameterNames) {
    return args.map((argument) => emitListElement(argument));
  }
  const slots = parameterNames.map(() => -1);
  const extra: number[] = [];
  const texts = args.map((argument) => emitListElement(argument));
  let position = 0;
  let last = -1;
  let canReorder = true;
  for (let i = 0; i < args.length; i++) {
    const argument = args[i]!;
    const index = argument instanceof NamedArgument ? parameterNames.indexOf(argument.name.name) : position++;
    const value = argument instanceof NamedArgument ? argument.value : argument;
    if (!(value instanceof IntLiteral || value instanceof FloatLiteral || value instanceof BigIntLiteral ||
      value instanceof LongLiteral || value instanceof CharacterLiteral || value instanceof StringLiteral ||
      value instanceof BooleanLiteral || value instanceof RegExpLiteral || value.kind === NodeKind.NullLiteral ||
      value.kind === NodeKind.UndefinedLiteral)) canReorder = false;
    if (index < 0 || index >= slots.length) {
      extra.push(i);
    } else {
      slots[index] = i;
      last = Math.max(last, index);
    }
  }
  const order = slots.slice(0, last + 1).concat(extra);
  // Evaluate effects in the caller (including await/yield and optional calls),
  // then permute only the resulting values.
  if (!canReorder && order.filter((i) => i >= 0).some((i, j) => i !== j)) {
    const values = order.map((i) => i < 0 ? "undefined" : `$$args[${i}]`);
    return [`...((...$$args) => [${values.join(", ")}])(${texts.join(", ")})`];
  }
  return order.map((i) => i < 0 ? "undefined" : texts[i]!);
}

function emitObjectPropertyKey(key: Expr, computed?: boolean): string {
  if (computed) return `[${emitListElement(key)}]`;
  if (key instanceof Identifier) return key.name;
  if (key instanceof StringLiteral) return JSON.stringify(key.value);
  return emitExpression(key);
}

function isStructuralMatcherPattern(expression: Expr): boolean {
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

function emitPatternTest(pattern: Expr, subject: string): string {
  if (pattern instanceof MatcherBindingPattern) {
    return pattern.typeAnnotation
      ? emitPrimitivePatternTest(pattern.typeAnnotation.name, subject) ?? `${subject} instanceof ${emitExpression(pattern.typeAnnotation)}`
      : "true";
  }
  if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
    return `${subject} ${pattern.operator} ${emitExpression(pattern.right)}`;
  }
  if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
    const operator = pattern.operator === "&&" ? "&&" : "||";
    return `(${emitPatternTest(pattern.left, subject)}) ${operator} (${emitPatternTest(pattern.right, subject)})`;
  }
  if (pattern instanceof RegExpLiteral) {
    return `typeof ${subject} === "string" && ${emitExpression(pattern)}.test(${subject})`;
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
        checks.push(emitCapturedPatternTest(property.value, `${subject}[${key}]`));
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
      checks.push(emitCapturedPatternTest(element, `${subject}[${subjectIndex}]`));
    }
    return checks.join(" && ");
  }
  if (isStructuralMatcherPattern(pattern)) {
    return `Object.is(${subject}, ${emitExpression(pattern)})`;
  }
  return `${subject} instanceof ${emitExpression(pattern)}`;
}

function emitCapturedPatternTest(pattern: Expr, value: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)) return emitPatternTest(pattern, value);
  return `(($_pattern) => ${emitPatternTest(pattern, "$_pattern")})(${value})`;
}

function emitExpression(expression: Expr, parentPrecedence: number = 0, side: "left" | "right" = "left", discarded = false): string {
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
        return emitIdentifier(expression as Identifier);
      case NodeKind.PropertyReferenceExpression:
        return emitPropertyReferenceExpression(expression as PropertyReferenceExpression);
      case NodeKind.CommaExpression: {
        const comma = expression as CommaExpression;
        return comma.expressions.map((child) => emitExpression(child, PREC_ASSIGNMENT)).join(", ");
      }
      case NodeKind.BinaryExpression: {
        const binary = expression as BinaryExpression;
        if (binary.operator === "|>") return emitPipeline(binary);
        const precedence = binaryPrecedence(binary.operator);
        const assoc: Assoc = binary.operator === "**" ? "right" : "left";

        const left = runtimeOperand(binary.left);
        const right = runtimeOperand(binary.right);
        const leftChildNeedsWrap = mixesNullish(binary.operator, left) ||
          (assoc === "right" && (left instanceof UnaryExpression ||
            left instanceof BinaryExpression && binaryPrecedence(left.operator) === precedence));
        const rightChildNeedsWrap = mixesNullish(binary.operator, right) ||
          (assoc === "left" && right instanceof BinaryExpression && binaryPrecedence(right.operator) === precedence);

        const leftText = maybeWrap(emitExpression(binary.left, precedence, "left"), leftChildNeedsWrap);
        const rightText = maybeWrap(emitExpression(binary.right, precedence, "right"), rightChildNeedsWrap);
        const operatorMethod = resolveOperatorMethod(binary);
        if (operatorMethod) {
          return emitOperatorMethodCall(operatorMethod, leftText, rightText);
        }
        // A type with only `operator<=>` (or only `operator==`) still gets the
        // derived comparisons, so `a < b`, `a == b`, `a != b`, ... work without
        // declaring each operator.
        const derivedComparison = resolveDerivedComparison(binary, leftText, rightText);
        if (derivedComparison) {
          return derivedComparison;
        }
        const typedIntegerBinary = emitTypedIntegerBinary(binary, leftText, rightText);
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
          return emitCapturedPatternTest(binary.right, leftText);
        }
        const emittedOperator = binary.operator === "is" ? "instanceof" : binary.operator;
        const binaryText = `${leftText} ${emittedOperator} ${rightText}`;
        if (isLongExpression(expression)) currentPrecedence = PREC_MEMBER;
        return wrapLongExpressionIfNeeded(expression, binaryText);
      }
      case NodeKind.RangeExpression: {
        const range = expression as RangeExpression;
        const cmp = range.exclusive ? "<" : "<=";
        return `(function*(s, e) { for (let n = s; n ${cmp} e; n++) yield n })(${emitListElement(range.start)}, ${emitListElement(range.end)})`;
      }
      case NodeKind.ChainExpression:
        return emitChainExpression(expression as ChainExpression);
      case NodeKind.AssignmentExpression: {
        const assignment = expression as AssignmentExpression;
        const delegateAssignment = emitVariableDelegateAssignment(assignment);
        if (delegateAssignment) {
          return delegateAssignment;
        }
        const extensionPropertyAssignment = emitExtensionPropertyWrite(assignment, discarded);
        if (extensionPropertyAssignment) {
          return extensionPropertyAssignment;
        }
        const indexOperatorAssignment = emitIndexOperatorAssignment(assignment);
        if (indexOperatorAssignment) {
          return indexOperatorAssignment;
        }
        const overloadedCompoundAssignment = emitOverloadedCompoundAssignment(assignment);
        if (overloadedCompoundAssignment) {
          return overloadedCompoundAssignment;
        }
        const optionalAssignment = emitOptionalAssignmentTarget(assignment);
        if (optionalAssignment) {
          return optionalAssignment;
        }
        const integerAssignment = emitIntegerWrite(assignment.left, compoundAssignmentBinaryOperator(assignment.operator), assignment.right);
        if (integerAssignment) return integerAssignment;
        const leftText = emitExpression(assignment.left, PREC_ASSIGNMENT, "left");
        const rightText = emitExpression(assignment.right, PREC_ASSIGNMENT, "right");
        return `${leftText} ${assignment.operator} ${rightText}`;
      }
      case NodeKind.AsExpression:
        return emitExpression((expression as AsExpression).expression, parentPrecedence, side);
      case NodeKind.SatisfiesExpression:
        return emitExpression((expression as SatisfiesExpression).expression, parentPrecedence, side);
      case NodeKind.NonNullExpression:
        return emitExpression((expression as NonNullExpression).expression, parentPrecedence, side);
      case NodeKind.ConditionalExpression: {
        const conditional = expression as ConditionalExpression;
        const test = emitExpression(conditional.test, PREC_CONDITIONAL + 1, "left");
        const consequent = emitExpression(conditional.consequent, PREC_ASSIGNMENT, "right");
        const alternate = emitExpression(conditional.alternate, PREC_ASSIGNMENT, "right");
        return `${test} ? ${consequent} : ${alternate}`;
      }
      case NodeKind.MemberExpression: {
        const member = expression as MemberExpression;
        const emittedObject = emitExpression(member.object, PREC_MEMBER, "left");
        const objectText = member.object instanceof IntLiteral || member.object instanceof FloatLiteral || member.object instanceof CharacterLiteral
          ? `(${emittedObject})`
          : emittedObject;
        if (!member.computed && member.property instanceof Identifier) {
          const propertyName = (member.property as Identifier).name;
          const receiverType = extensionPropertyReceiverType(member, activeState.extensionProperties);
          if (receiverType) {
            return emitExtensionMethodCall(extensionPropertyRuntimeName(receiverType, propertyName), emittedObject, [], member.optional === true);
          }
          // Member property names are not affected by `@JsName`; emit them as-is
          // rather than routing through identifier renaming.
          const access = member.optional ? "?." : ".";
          return `${objectText}${access}${propertyName}`;
        }
        if (member.computed) {
          const enumComputed = emitEnumComputedMemberExpression(member, objectText);
          if (enumComputed) {
            return enumComputed;
          }
          if (member.optional !== true) {
            const indexArguments = computedMemberIndexArguments(member);
            const operatorMethod = resolveOperatorMethodForArguments(member.object, "[]", indexArguments);
            if (operatorMethod) {
              const argumentTexts = indexArguments.map((argument) => emitExpression(argument, PREC_ASSIGNMENT, "right"));
              return operatorMethod.extension
                ? `${operatorMethod.emittedName}(${objectText}, ${argumentTexts.join(", ")})`
                : `${objectText}.${operatorMethod.emittedName}(${argumentTexts.join(", ")})`;
            }
          }
          return member.optional
            ? `${objectText}?.[${emitExpression(member.property)}]`
            : `${objectText}[${emitExpression(member.property)}]`;
        }
        const access = member.optional ? "?." : ".";
        return `${objectText}${access}${emitExpression(member.property, PREC_MEMBER, "right")}`;
      }
      case NodeKind.CallExpression: {
        const call = expression as CallExpression;
        if (call.templateParts) {
          let template = emitExpression(call.callee, PREC_MEMBER) + "`";
          for (let index = 0; index < call.templateParts.length; index += 1) {
            if (index > 0) {
              template += "${" + emitExpression(call.args[index - 1]!) + "}";
            }
            template += call.templateParts[index]!;
          }
          return template + "`";
        }
        if (call.callee instanceof Identifier && (call.callee as Identifier).name === "int" && call.args.length === 1) {
          return `(${emitExpression(call.args[0]!, PREC_ASSIGNMENT)} | 0)`;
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
          const receiverText = emitExpression(receiver, PREC_ASSIGNMENT, "right");
          const blockText = emitExpression(call.args[0]!, PREC_ASSIGNMENT, "right");
          if (call.optional === true) {
            return `(($$receiver_block) => $$receiver_block == null ? undefined : (($$receiver_block_value) => { (${blockText})($$receiver_block_value); return $$receiver_block_value; })($$receiver_block))(${receiverText})`;
          }
          return `(($$receiver_block) => { (${blockText})($$receiver_block); return $$receiver_block; })(${receiverText})`;
        }
        const javaScriptImplementation = emitJavaScriptImplementationCall(call);
        if (javaScriptImplementation) {
          return javaScriptImplementation;
        }
        const extensionMethodName = resolveExtensionMethodCall(call);
        if (extensionMethodName) {
          const member = call.callee as MemberExpression;
          const receiverText = emitExpression(member.object, PREC_MEMBER, "left");
          return emitExtensionMethodCall(
            extensionMethodName,
            receiverText,
            emitCallArgumentTexts(call.callee, call.args),
            member.optional === true
          );
        }
        if (
          !call.optional &&
          call.callee instanceof Identifier &&
          activeExtensionReceiverTypeName &&
          activeState.implicitReceiverExtensionIdentifiers.has(call.callee as Node)
        ) {
          const methodName = (call.callee as Identifier).name;
          const resolvedReceiverType = activeState.implicitReceiverExtensionIdentifiers.get(call.callee as Node)!;
          const receiverMethods = [
            ...(activeState.extensionMethods.get(resolvedReceiverType) ?? []),
            ...universalExtensionMethods()
          ];
          const candidates = receiverMethods?.filter((m) => m.name === methodName);
          if (candidates && candidates.length > 0) {
            const argumentTypes = call.args.map((arg) =>
              typeMangleName(activeState.expressionTypes?.get(arg as unknown as Node))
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
              const thisReceiver = activeLambdaReceiverExpression ?? (activeExtensionThis ? "$this" : "this");
              const callArguments = [thisReceiver, ...emitCallArgumentTexts(call.callee, call.args)];
              return `${resolvedName}(${callArguments.join(", ")})`;
            }
          }
        }
        const overloadedName = resolveOverloadedFunctionCall(call);
        const calleeText = overloadedName ?? emitExpression(call.callee, PREC_MEMBER, "left");
        const argumentsText = emitCallArgumentTexts(call.callee, call.args).join(", ");
        const isClassCall =
          call.optional !== true &&
          isConstructableCallee(call.callee);
        return isClassCall
          ? `new ${calleeText}(${argumentsText})`
          : `${calleeText}${call.optional ? "?." : ""}(${argumentsText})`;
      }
      case NodeKind.NewExpression: {
        const newExpression = expression as NewExpression;
        let base = runtimeOperand(newExpression.callee);
        while (base instanceof MemberExpression) base = runtimeOperand(base.object);
        const calleeText = maybeWrap(emitExpression(newExpression.callee, PREC_MEMBER, "left"), base instanceof CallExpression);
        if (newExpression.args) {
          return `new ${calleeText}(${emitCallArgumentTexts(newExpression.callee, newExpression.args).join(", ")})`;
        }
        return `new ${calleeText}`;
      }
      case NodeKind.UnaryExpression: {
        const unary = expression as UnaryExpression;
        if (unary.operator === "delete" && unary.argument instanceof Identifier && unary.argument.name === "%") return "true";
        if (unary.operator === "go") {
          // `go expr` is a compile-time marker that opts out of sync auto-await; emit the inner
          // expression unchanged so the underlying Promise flows through untouched.
          return emitExpression(unary.argument, parentPrecedence, side);
        }
        const unaryOperatorMethod = resolveUnaryOperatorMethod(unary);
        if (unaryOperatorMethod) {
          const argumentText = emitExpression(unary.argument, PREC_MEMBER, "left");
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
        const operand = emitExpression(unary.argument, PREC_UNARY, "right");
        // Adjacent signs would become an increment or decrement token.
        const separate = (unaryOperator === "+" || unaryOperator === "-") && operand.startsWith(unaryOperator);
        const unaryText = unaryOperator + maybeWrap(operand, separate);
        if (unary.operator === "-" && isBuiltinTypeNamed(activeState.expressionTypes?.get(expression), "int")) {
          currentPrecedence = PREC_MEMBER;
          return `(${unaryText} | 0)`;
        }
        if (isLongExpression(expression)) currentPrecedence = PREC_MEMBER;
        return wrapLongExpressionIfNeeded(expression, unaryText);
      }
      case NodeKind.UpdateExpression: {
        const update = expression as UpdateExpression;
        const delegateUpdate = emitVariableDelegateUpdate(update);
        if (delegateUpdate) {
          return delegateUpdate;
        }
        const extensionUpdate = emitExtensionPropertyWrite(update, discarded);
        if (extensionUpdate) return extensionUpdate;
        const integerUpdate = emitIntegerWrite(update.argument, update.operator === "++" ? "+" : "-", undefined, update.prefix);
        if (integerUpdate) {
          currentPrecedence = PREC_MEMBER;
          return integerUpdate;
        }
        if (update.prefix) {
          return `${update.operator}${emitExpression(update.argument, PREC_UNARY, "right")}`;
        }
        return `${emitExpression(update.argument, PREC_UPDATE, "left")}${update.operator}`;
      }
      case NodeKind.SpreadExpression:
        return `...${emitExpression((expression as SpreadExpression).argument, PREC_UNARY, "right")}`;
      case NodeKind.NamedArgument:
        // Reached only when a named argument is emitted outside a call's
        // argument list; emit its value so the output stays valid.
        return emitExpression((expression as NamedArgument).value, parentPrecedence, side);
      case NodeKind.ArrayLiteral: {
        const elements = (expression as ArrayLiteral).elements;
        const trailingHole = elements[elements.length - 1] instanceof ArrayHole;
        return `[${elements.map(emitListElement).join(", ")}${trailingHole ? "," : ""}]`;
      }
      case NodeKind.ArrayComprehension:
        return emitArrayComprehension(expression as ArrayComprehension);
      case NodeKind.ObjectLiteral: {
        const objectLiteral = expression as ObjectLiteral;
        return `{${objectLiteral.properties
          .map((property) => {
            if (property instanceof ObjectSpreadProperty) {
              return `...${emitExpression((property as ObjectSpreadProperty).argument)}`;
            }
            const objectProperty = property as ObjectProperty;
            if (objectProperty.shorthand && objectProperty.value instanceof AssignmentExpression) {
              return emitExpression(objectProperty.value);
            }
            if (objectProperty.shorthand && objectProperty.key instanceof Identifier) {
              const identifier = objectProperty.key as Identifier;
              const delegate = activeState.variableDelegates.get(identifier.name);
              return delegate
                ? `${identifier.name}: ${emitVariableDelegateRead(delegate)}`
                : identifier.name;
            }
            const key = emitObjectPropertyKey(objectProperty.key, objectProperty.computed);
            if (objectProperty.method && objectProperty.value instanceof FunctionExpression) {
              const fn = objectProperty.value as FunctionExpression;
              const prefix = objectProperty.accessorKind ? objectProperty.accessorKind + " " : asyncEmitPrefix(fn.async, fn.sync);
              return withVariableDelegateShadows<string>(
                functionParameterBindingNames(fn.parameters),
                () => `${prefix}${key}(${emitFunctionParameters(fn.parameters)}) ${emitScopedBlock(fn.body)}`
              );
            }
            return `${key}: ${emitListElement(objectProperty.value)}`;
          })
          .join(", ")}}`;
      }
      case NodeKind.ArrowFunctionExpression: {
        const arrow = expression as ArrowFunctionExpression;
        if (arrow.contextualObjectLiteral && !(activeState.expressionTypes?.get(expression as unknown as Node) instanceof FunctionType)) {
          return emitExpression(arrow.contextualObjectLiteral, parentPrecedence, side);
        }
        const receiverInfo = activeState.receiverLambdas.get(arrow as Node);
        const valueParameters = receiverInfo?.implicitReceiverAlias ? arrow.parameters.slice(1) : arrow.parameters;
        const receiverName = receiverInfo
          ? `__vexa_receiver_${sanitizeManglePart(receiverInfo.label)}_${activeState.generatedSymbolCounter++}`
          : null;
        const valueParameterText = emitFunctionParameters(valueParameters);
        const emittedParameters = receiverName
          ? valueParameterText.length > 0 ? `${receiverName}, ${valueParameterText}` : receiverName
          : valueParameterText;
        const parameters = `(${emittedParameters})`;
        const shadowNames = receiverName
          ? [receiverName, ...functionParameterBindingNames(valueParameters)]
          : functionParameterBindingNames(valueParameters);
        return withVariableDelegateShadows<string>(shadowNames, () => {
          const previousReceiver = activeLambdaReceiverExpression;
          const previousLabels = activeLambdaReceiverLabels;
          const previousReceiverType = activeExtensionReceiverTypeName;
          if (receiverInfo && receiverName) {
            activeLambdaReceiverExpression = receiverName;
            activeLambdaReceiverLabels = new Map(previousLabels).set(receiverInfo.label, receiverName);
            activeExtensionReceiverTypeName = typeToString(receiverInfo.receiverType).replace(/<.*$/, "");
          }
          try {
            const receiverAlias = receiverInfo?.implicitReceiverAlias && receiverName
              ? `const it = ${receiverName};`
              : "";
            const prefix = `${asyncEmitPrefix(arrow.async, arrow.sync)}${parameters} => `;
            if (arrow.body instanceof BlockStatement) {
              const block = emitScopedBlock(arrow.body as BlockStatement);
              return prefix + (receiverAlias ? `{\n${receiverAlias}${block.slice(1)}` : block);
            }
            const bodyExpression = arrow.body as Expr;
            const scope = withOptionalAssignmentTempScope<string>(() => emitListElement(bodyExpression));
            const bodyText = scope.result;
            if (scope.temps.length > 0) {
              const temps = emitOptionalAssignmentTempDeclaration(scope.temps);
              const declarations = receiverAlias ? `${receiverAlias}\n${temps}` : temps;
              return prefix + `{\n${declarations}\nreturn ${bodyText};\n}`;
            }
            if (receiverAlias) {
              return prefix + `{ ${receiverAlias} return ${bodyText}; }`;
            }
            return prefix + (bodyText.startsWith("{") ? `(${bodyText})` : bodyText);
          } finally {
            activeLambdaReceiverExpression = previousReceiver;
            activeLambdaReceiverLabels = previousLabels;
            activeExtensionReceiverTypeName = previousReceiverType;
          }
        });
      }
      case NodeKind.FunctionExpression: {
        const fn = expression as FunctionExpression;
        const name = fn.name ? ` ${fn.name.name}` : "";
        return withVariableDelegateShadows<string>(
          functionParameterBindingNames(fn.parameters),
          () => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""}${name}(${emitFunctionParameters(fn.parameters)}) ${emitScopedBlock(fn.body)}`
        );
      }
      case NodeKind.ClassExpression:
        return emitClassLike(expression as ClassExpression);
      case NodeKind.JsxElement:
        return emitJsxElement(expression as JsxElement);
      case NodeKind.JsxFragment:
        return emitJsxFragment(expression as JsxFragment);
      default:
        return "undefined";
    }
  };

  let self: string = emitSelf();
  let effectivePrecedence = currentPrecedence;

  if (isAutoAwaited(expression)) {
    // Wrap the (Promise-typed) expression in an implicit `await`. The awaited result binds as a
    // unary expression, so parenthesize the operand when it would otherwise bind looser.
    self = `await ${maybeWrap(self, currentPrecedence < PREC_UNARY)}`;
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

function runtimeEnumInfo(enumStatement: EnumStatement): RuntimeEnumInfo {
  const rawValues: Array<string | number> = [];
  let nextNumericValue = 0;
  for (const member of enumStatement.members) {
    if (!member.initializer) {
      rawValues.push(nextNumericValue);
      nextNumericValue += 1;
      continue;
    }
    if (member.initializer instanceof IntLiteral || member.initializer instanceof CharacterLiteral) {
      rawValues.push(member.initializer.value);
      nextNumericValue = member.initializer.value + 1;
      continue;
    }
    if (member.initializer instanceof StringLiteral) {
      rawValues.push((member.initializer as StringLiteral).value);
    }
  }
  return {
    memberNames: new Set(enumStatement.members.map((member) => member.name.name)),
    rawValues
  };
}

function emitEnumComputedMemberExpression(member: MemberExpression, objectText: string): string | null {
  const directEnumName =
    member.object instanceof Identifier
      ? (member.object as Identifier).name
      : null;
  const objectType = activeState.expressionTypes?.get(member.object as unknown as Node);
  const enumName =
    directEnumName && activeState.enumInfos.has(directEnumName)
      ? directEnumName
      : objectType instanceof NamedType && activeState.enumInfos.has(objectType.name)
        ? objectType.name
        : null;
  if (!enumName) {
    return null;
  }
  const enumInfo = activeState.enumInfos.get(enumName);
  if (!enumInfo) {
    return null;
  }

  const keyText = emitExpression(member.property);
  const memberNameList: string[] = [];
  for (const memberName of enumInfo.memberNames) memberNameList.push(memberName);
  const memberNames = JSON.stringify(memberNameList);
  const body = `(function ($enum, $key) { return ${memberNames}.includes($key) ? $enum[$key] : Object.values($enum).includes($key) ? $key : undefined; })(${objectText}, ${keyText})`;
  return member.optional ? `(${objectText} == null ? undefined : ${body})` : body;
}

function emitFunctionParameters(parameters: FunctionParameter[]): string {
  return parameters
    .filter((parameter) => parameter.thisParameter !== true)
    .map((parameter) => {
      const restPrefix = parameter.rest ? "..." : "";
      if (parameter.defaultValue) {
        return `${restPrefix}${emitBindingName(parameter.name)} = ${emitListElement(parameter.defaultValue)}`;
      }
      return `${restPrefix}${emitBindingName(parameter.name)}`;
    })
    .join(", ");
}

function emitBindingElement(element: BindingElement, objectPattern: boolean): string {
  const rest = element.rest ? "..." : "";
  const name = emitBindingName(element.name);
  const property = objectPattern && element.propertyName
    ? `${emitObjectPropertyKey(element.propertyName, element.computed)}: `
    : "";
  const initializer = element.initializer ? ` = ${emitListElement(element.initializer)}` : "";
  return `${rest}${property}${name}${initializer}`;
}

function emitBindingName(binding: BindingName): string {
  if (binding instanceof Identifier) return resolveJsName(binding.name);
  if (binding instanceof ObjectBindingPattern) {
    return `{ ${binding.elements.map((element) => emitBindingElement(element, true)).join(", ")} }`;
  }
  const elements = binding.elements.map((element) => element instanceof BindingHole ? "" : emitBindingElement(element, false)).join(", ");
  const trailingHole = binding.elements.at(-1) instanceof BindingHole ? "," : "";
  return `[${elements}${trailingHole}]`;
}

function emitNamedInitializer(expression: Expr, name: string | undefined): string {
  return expression instanceof ClassExpression && !expression.name && name
    ? emitClassLike(expression, undefined, name)
    : emitListElement(expression);
}

function emitDefaultExpression(expression: Expr): string {
  return expression instanceof ClassExpression && !expression.name
    ? emitClassLike(expression, undefined, "default")
    : emitExpression(expression);
}

function emitVarDeclarator(declarator: VarDeclarator): string {
  if (declarator.delegate && declarator.name instanceof Identifier) {
    return `${variableDelegateBackingName(declarator.name.name)} = ${emitListElement(declarator.delegate)}`;
  }
  if (declarator.initializer) {
    return `${emitBindingName(declarator.name)} = ${emitNamedInitializer(declarator.initializer, declarator.name instanceof Identifier ? declarator.name.name : undefined)}`;
  }
  return emitBindingName(declarator.name);
}

function emitVarStatementBody(statement: VarStatement): string {
  if (statement.declarations && statement.declarations.length > 0) {
    return statement.declarations.map((declaration) => emitVarDeclarator(declaration)).join(", ");
  }
  if (statement.initializer) {
    return `${emitBindingName(statement.name)} = ${emitNamedInitializer(statement.initializer, statement.name instanceof Identifier ? statement.name.name : undefined)}`;
  }
  return emitBindingName(statement.name);
}

function emitVarStatement(statement: VarStatement): string {
  if (statement.declared) {
    return "";
  }
  if (statement.declarations && statement.declarations.some((declaration) => declaration.delegate)) {
    return statement.declarations.map((declaration) => {
      const kind = declaration.delegate ? "const" : normalizeVarKind(statement.declarationKind);
      return `${kind} ${emitVarDeclarator(declaration)};`;
    }).join("\n");
  }
  if (statement.delegate && statement.name instanceof Identifier) {
    return `const ${variableDelegateBackingName(statement.name.name)} = ${emitListElement(statement.delegate)};`;
  }
  return `${normalizeVarKind(statement.declarationKind)} ${emitVarStatementBody(statement)};`;
}

function emitBlock(statement: BlockStatement): string {
  if (statement.body.length === 0) {
    return "{}";
  }
  return withVariableDelegateScope(statement.body, () => `{
${statement.body.map((child) => emitStatement(child)).join("\n")}
}`);
}

function shouldWrapExpressionStatement(expression: Expr): boolean {
  if (!(expression instanceof AssignmentExpression)) {
    return false;
  }
  const left = (expression as AssignmentExpression).left;
  return left instanceof ObjectLiteral || left instanceof ArrayLiteral;
}

function emitScopedBlock(statement: BlockStatement): string {
  const scope = withVariableDelegateScope(statement.body, () =>
    withOptionalAssignmentTempScope<string[]>(() =>
      statement.body.map((child) => emitStatement(child))
    )
  );
  const emittedStatements = scope.result;
  const temps = scope.temps;
  const lines = temps.length > 0
    ? [emitOptionalAssignmentTempDeclaration(temps), ...emittedStatements]
    : emittedStatements;
  if (lines.length === 0) {
    return "{}";
  }
  return `{
${lines.join("\n")}
}`;
}

function emitForIteratorHeader(iterator: ForStatement["iterator"]): string {
  if (!iterator) {
    return "";
  }

  if (iterator instanceof VarStatement) {
    const varStatement = iterator as VarStatement;
    return `${normalizeVarKind(varStatement.declarationKind)} ${emitVarStatementBody(varStatement)}`;
  }

  if (iterator instanceof Identifier) {
    return (iterator as Identifier).name;
  }

  return emitExpression(iterator as Expr);
}

function classInstanceMemberNames(statement: ClassStatement, members: Array<ClassFieldMember | ClassMethodMember>): Set<string> {
  const names = new Set<string>();
  for (const parameter of statement.primaryConstructorParameters ?? []) {
    names.add(parameter.name.name);
  }
  for (const member of members) {
    if (!(member instanceof ClassMethodMember) || member.name.name !== "constructor") continue;
    const constructor = member as ClassMethodMember;
    for (const parameter of constructor.parameters) {
      if (parameter.name instanceof Identifier && (parameter.accessModifier !== undefined || parameter.isReadonly === true)) {
        names.add(parameter.name.name);
      }
    }
  }
  for (const member of members) {
    if (member.name.name !== "constructor" && member.isStatic !== true) {
      names.add(member.name.name);
    }
  }
  return names;
}

function emitClassDelegateTarget(expression: Expr, instanceMemberNames: Set<string>): string {
  if (expression instanceof ObjectLiteral) {
    const objectLiteral = expression as ObjectLiteral;
    if (objectLiteral.properties.length === 1) {
      const property = objectLiteral.properties[0]!;
      if (property instanceof ObjectProperty && (property as ObjectProperty).shorthand === true) {
        return emitClassDelegateTarget((property as ObjectProperty).value, instanceMemberNames);
      }
    }
  }
  if (expression instanceof Identifier && instanceMemberNames.has((expression as Identifier).name)) {
    return `this.${(expression as Identifier).name}`;
  }
  if (expression instanceof ArrowFunctionExpression || expression instanceof FunctionExpression) {
    return `(${emitExpression(expression, PREC_MEMBER, "left")})()`;
  }
  return emitExpression(expression, PREC_MEMBER, "left");
}

function emitClassDelegateMembers(statement: ClassStatement, members: Array<ClassFieldMember | ClassMethodMember>): string[] {
  const existingNames = new Set(members.map((member) => member.name.name));
  const instanceMemberNames = classInstanceMemberNames(statement, members);
  const lines: string[] = [];
  for (const classDelegate of statement.classDelegates ?? []) {
    for (const rawInterfaceMember of activeState.interfaceMembers.get(classDelegate.typeAnnotation.name) ?? []) {
      const interfaceMember = rawInterfaceMember as InterfaceMember;
      const target = emitClassDelegateTarget(classDelegate.expression, instanceMemberNames);
      if (interfaceMember instanceof InterfacePropertyMember) {
        const property = interfaceMember as InterfacePropertyMember;
        if (existingNames.has(property.name.name)) continue;
        existingNames.add(property.name.name);
        lines.push(`get ${property.name.name}() { return ${target}.${property.name.name}; }`);
      } else {
        const method = interfaceMember as InterfaceMethodMember;
        if (existingNames.has(method.name.name)) continue;
        existingNames.add(method.name.name);
        const parameters = emitFunctionParameters(method.parameters);
        const argumentNames = method.parameters
          .filter((parameter) => parameter.thisParameter !== true)
          .map((parameter) => (parameter.name as Identifier).name);
        lines.push(`${method.name.name}(${parameters}) { return ${target}.${method.name.name}(${argumentNames.join(", ")}); }`);
      }
    }
  }
  return lines;
}

function emitClassPrimaryConstructor(
  parameters: ClassPrimaryConstructorParameter[] | undefined,
  members: Array<ClassFieldMember | ClassMethodMember>,
  initBlocks: readonly ClassInitBlock[] = [],
  baseArguments: readonly Expr[] | undefined = undefined,
  hasBaseClass = false,
  decorations?: ClassDecorators
): string | null {
  if ((!parameters || parameters.length === 0) && baseArguments === undefined) {
    return null;
  }

  const hasExplicitConstructor = members.some(
    (member) => member instanceof ClassMethodMember && member.name.name === "constructor"
  );
  if (hasExplicitConstructor) {
    return null;
  }

  const primaryParameters = parameters ?? [];
  const params = primaryParameters
    .map((parameter) => {
      const name = parameter.name.name;
      return parameter.defaultValue ? `${name} = ${emitListElement(parameter.defaultValue)}` : name;
    })
    .join(", ");
  const assignments: string[] = [];

  if (hasBaseClass) {
    assignments.push(`super(${(baseArguments ?? []).map((argument) => emitListElement(argument)).join(", ")});`);
  }

  for (const parameter of primaryParameters) {
    assignments.push(`this.${(parameter.name as Identifier).name} = ${(parameter.name as Identifier).name};`);
  }
  for (const member of members) {
    if (
      !(member instanceof ClassFieldMember) ||
      member.isStatic === true ||
      member.computed === true ||
      (!member.initializer && !decorations?.indices.has(member))
    ) {
      continue;
    }
    const index = decorations?.indices.get(member);
    const value = member.initializer ? emitListElement(member.initializer) : "void 0";
    if (index !== undefined && decorations) {
      assignments.push(`this.${member.name.name} = ${decorations.state}.init(${index}, this, ${value});`);
      assignments.push(`${decorations.state}.after(${index}, this);`);
    } else {
      assignments.push(`this.${member.name.name} = ${value};`);
    }
  }
  for (const initBlock of initBlocks) {
    assignments.push(...initBlock.body.body.map((statement) => emitStatement(statement)));
  }

  return `constructor(${params}) {${assignments.length > 0 ? ` ${assignments.join(" ")}` : ""} }`;
}

function isParameterProperty(parameter: FunctionParameter): boolean {
  return parameter.accessModifier !== undefined || parameter.isReadonly === true;
}

function emitConstructorBlock(method: ClassMethodMember, initBlocks: readonly ClassInitBlock[] = []): string {
  const assignments = method.parameters
    .filter(isParameterProperty)
    .map((parameter) => `this.${(parameter.name as Identifier).name} = ${(parameter.name as Identifier).name};`);
  const scope = withOptionalAssignmentTempScope<string[]>(() =>
    method.body.body.map((statement) => emitStatement(statement))
  );
  const emittedStatements = scope.result;
  const temps = scope.temps;
  const firstStatement = method.body.body[0];
  const insertAt = firstStatement instanceof ExprStatement &&
    (firstStatement as ExprStatement).expression instanceof CallExpression &&
    ((firstStatement as ExprStatement).expression as CallExpression).callee instanceof Identifier &&
    (((firstStatement as ExprStatement).expression as CallExpression).callee as Identifier).name === "super"
      ? 1
      : 0;
  if (temps.length > 0) {
    emittedStatements.splice(insertAt, 0, emitOptionalAssignmentTempDeclaration(temps));
  }
  if (assignments.length === 0 && temps.length === 0 && initBlocks.length === 0) {
    return emitBlock(method.body);
  }
  if (assignments.length > 0) {
    emittedStatements.splice(insertAt, 0, assignments.join("\n"));
  }
  if (initBlocks.length > 0) {
    const emittedInitStatements = initBlocks.flatMap((initBlock) =>
      initBlock.body.body.map((statement) => emitStatement(statement))
    );
    emittedStatements.splice(insertAt + (assignments.length > 0 ? 1 : 0), 0, ...emittedInitStatements);
  }
  return `{
${emittedStatements.join("\n")}
}`;
}

function emitClassMember(
  member: ClassFieldMember | ClassMethodMember,
  initBlocks: readonly ClassInitBlock[] = [],
  initializeInstanceFieldInConstructor = false,
  accessorName = "",
  decorations?: ClassDecorators,
  legacyKey?: string
): string {
  const index = decorations?.indices.get(member);
  const state = decorations?.state;
  const computedKey = (key: Expr): string => {
    const slot = decorations?.keys.get(member);
    if (slot !== undefined) return `[${state}.key(${slot})]`;
    const name = emitExpression(key);
    return legacyKey ? `[${legacyKey} = ${name}]` : `[${name}]`;
  };
  const staticPrefix = member.isStatic === true ? "static " : "";
  if (member instanceof ClassFieldMember) {
    const field = member as ClassFieldMember;
    const fieldName = field.computed === true
      ? computedKey(field.computedKey!)
      : field.name.name;
    let declaration = fieldName;
    let suffix = "";
    if (field.autoAccessor) {
      declaration = accessorName;
      const hidden = index !== undefined && fieldName.startsWith("#");
      const key = hidden ? `[${state}.hidden(${index})]` : fieldName;
      suffix = `\n${staticPrefix}get ${key}() { return this.${declaration}; }\n${staticPrefix}set ${key}(value) { this.${declaration} = value; }`;
      if (hidden) {
        suffix += `\n${staticPrefix}get ${fieldName}() { return ${state}.descriptor(${index}).get.call(this); }`;
        suffix += `\n${staticPrefix}set ${fieldName}(value) { ${state}.descriptor(${index}).set.call(this, value); }`;
      }
    }
    const value = field.initializer && !initializeInstanceFieldInConstructor ? emitListElement(field.initializer) : "";
    if (index !== undefined && !initializeInstanceFieldInConstructor) {
      const after = field.isStatic
        ? `static { ${state}.after(${index}, this); }`
        : `#${state}After${index} = ${state}.after(${index}, this);`;
      return `${staticPrefix}${declaration} = ${state}.init(${index}, this, ${value || "void 0"});\n${after}${suffix}`;
    }
    return `${staticPrefix}${declaration}${value ? " = " + value : ""};${suffix}`;
  }

  const method = member as ClassMethodMember;
  const accessorPrefix = method.accessorKind ? `${method.accessorKind} ` : "";
  const asyncPrefix = asyncEmitPrefix(method.async, method.sync);
  const generatorPrefix = method.generator === true ? "*" : "";
  const methodName = method.computed
    ? computedKey(method.computedKey!)
    : method.operator
      ? operatorMethodName(method.operator, method.parameters)
      : method.name.name;
  return withVariableDelegateShadows<string>(functionParameterBindingNames(method.parameters), () => {
    const body = methodName === "constructor" ? emitConstructorBlock(method, initBlocks) : emitScopedBlock(method.body);
    const hidden = index !== undefined && methodName.startsWith("#");
    const key = hidden ? `[${state}.hidden(${index})]` : methodName;
    const code = `${staticPrefix}${asyncPrefix}${accessorPrefix}${generatorPrefix}${key}(${emitFunctionParameters(method.parameters)}) ${body}`;
    if (!hidden) return code;
    const descriptor = `${state}.descriptor(${index})`;
    const forward = method.accessorKind === "set"
      ? `set ${methodName}(value) { ${descriptor}.set.call(this, value); }`
      : `get ${methodName}() { return ${descriptor}.${method.accessorKind ? "get.call(this)" : "value"}; }`;
    return `${code}\n${staticPrefix}${forward}`;
  });
}

const hostIntrinsics = new Map(Object.entries(hostIntrinsicExpressions));

function emitForeignLibraryClass(statement: ClassStatement, resolvedName: string): string {
  const library = foreignLibraryForClass(statement)!;
  const methods = statement.members.filter((member): member is ClassMethodMember => member instanceof ClassMethodMember);
  const descriptors: string[] = [];
  const methodLines: string[] = [];
  for (const method of methods) {
    const symbolName = foreignSymbolName(method);
    const signatureOnly = method.missingBody || (statement.declared && method.body.body.length === 0);
    if (!method.isStatic || !signatureOnly || method.typeParameters?.length || method.parameters.some((parameter) =>
      !(parameter.name instanceof Identifier) || parameter.rest)) {
      throw new Error("@FFILibrary supports static, non-generic signature-only methods with identifier parameters");
    }
    const parameterTypes = method.parameters.map((parameter) => {
      const typeName = parameter.typeAnnotation?.name ?? "";
      const mapped = activeState.foreignStructNames.has(typeName) ? "buffer" : foreignDenoType(typeName);
      if (!mapped) throw new Error(`@FFILibrary cannot map parameter type '${typeName}'`);
      return mapped;
    });
    const declaredReturnTypeName = method.returnType?.name ?? "void";
    const returnDefinition = foreignReturnDefinition(declaredReturnTypeName);
    const returnTypeName = returnDefinition.valueTypeName;
    const resultType = foreignDenoType(returnTypeName, true);
    if (!resultType) throw new Error(`@FFILibrary cannot map return type '${declaredReturnTypeName}'`);
    descriptors.push(`${method.name.name}: {${symbolName !== method.name.name ? ` name: ${JSON.stringify(symbolName)},` : ""} parameters: ${JSON.stringify(parameterTypes)}, result: ${JSON.stringify(resultType)}${returnDefinition.async ? ", nonblocking: true" : ""} }`);

    const parameters = method.parameters.map((parameter) => (parameter.name as Identifier).name);
    const preamble: string[] = [];
    const argumentsText = method.parameters.map((parameter, index) => {
      const name = (parameter.name as Identifier).name;
      if (parameter.typeAnnotation?.name === "string") {
        const encodedName = `__vexa_argument_${index}`;
        preamble.push(`const ${encodedName} = new TextEncoder().encode(${name} + "\\0");`);
        return encodedName;
      }
      if (parameter.typeAnnotation?.name === "ArrayBuffer") return `new Uint8Array(${name})`;
      if (parameter.typeAnnotation?.name === "FFIPointer") return `${name}?.pointer ?? null`;
      if (activeState.foreignStructNames.has(parameter.typeAnnotation?.name ?? "")) return `new Uint8Array(${name}.buffer)`;
      if (parameter.typeAnnotation?.name === "boolean") return `(${name} ? 1 : 0)`;
      return name;
    }).join(", ");
    const invocation = `__vexa_library().symbols.${method.name.name}(${argumentsText})`;
    const convertResult = (value: string): string => returnTypeName === "boolean"
      ? `${value} !== 0`
      : returnTypeName === "FFIPointer"
        ? `__vexa_pointer(${value})`
        : value;
    const result = returnDefinition.async
      ? returnTypeName === "void"
        ? `return ${invocation};`
        : `return ${invocation}.then(__vexa_result => ${convertResult("__vexa_result")});`
      : returnTypeName === "void"
        ? `${invocation};`
        : `return ${convertResult(invocation)};`;
    methodLines.push(`static ${method.name.name}(${parameters.join(", ")}) { ${[...preamble, result].join(" ")} }`);
  }
  return [
    `const ${resolvedName} = (() => {`,
    `const __vexa_paths = ${JSON.stringify(library.paths)};`,
    `const __vexa_symbols = { ${descriptors.join(", ")} };`,
    foreignLibraryRuntime.trimEnd(),
    `throw new Error("Unable to open native library for ${resolvedName}: " + String(__vexa_error ?? __vexa_paths.join(", ")));`,
    "};",
    `return class ${resolvedName} { ${methodLines.join(" ")} };`,
    "})();",
  ].join("\n");
}

function emitForeignStructClass(statement: ClassStatement, resolvedName: string): string {
  const definition = foreignStructForClass(statement)!;
  const constructorFields = definition.fields.filter((field) => field.constructorParameter);
  const parameters = constructorFields.map((field) =>
    `${field.name}${field.constructorDefaultValue ? ` = ${emitExpression(field.constructorDefaultValue)}` : ""}`
  ).join(", ");
  const assignments = constructorFields.map((field) => `this.${field.name} = ${field.name};`).join(" ");
  const accessors = definition.fields.flatMap((field) => {
    const endian = field.size > 1 ? ", true" : "";
    const read = `this.__vexaView.${field.dataViewGetter}(${field.offset}${endian})`;
    const writeValue = field.typeName === "boolean"
      ? "(value ? 1 : 0)"
      : field.typeName === "long"
        ? "BigInt(value)"
        : "value";
    const returned = field.typeName === "boolean" ? `${read} !== 0` : read;
    return [
      `get ${field.name}() { return ${returned}; }`,
      `set ${field.name}(value) { this.__vexaView.${field.dataViewSetter}(${field.offset}, ${writeValue}${endian}); }`,
    ];
  });
  return [
    `class ${resolvedName} {`,
    `static byteLength = ${definition.size};`,
    `constructor(${parameters}) { this.buffer = new ArrayBuffer(${definition.size}); this.__vexaView = new DataView(this.buffer);${assignments ? ` ${assignments}` : ""} }`,
    ...accessors,
    "}",
  ].join("\n");
}

function emitClassLike(classLike: ClassStatement | ClassExpression, resolvedName?: string, inferredName?: string): string {
  const members = classLike.members.filter(member =>
    !(member instanceof ClassFieldMember) || member.declared !== true
  );
  const initBlocks = classLike.initBlocks ?? [];
  let runtimeBaseName = classLike.extendsType &&
    (activeState.sourceLanguage === "typescript" ||
      !activeState.interfaceNames.has(classLike.extendsType.name) ||
      activeState.classNames.has(classLike.extendsType.name) ||
      activeState.runtimeConstructorNames.has(eraseTypeArguments(classLike.extendsType.name)))
    ? eraseTypeArguments(classLike.extendsType.name)
    : null;
  const factory = classLike.extendsType && classLike.extendsArguments &&
    (activeState.sourceLanguage === "typescript" || activeState.expressionTypes?.has(classLike.extendsType));
  if (factory && classLike.extendsType && classLike.extendsArguments) {
    const callee = new Identifier(eraseTypeArguments(classLike.extendsType.name));
    runtimeBaseName = emitListElement(new CallExpression(callee, classLike.extendsArguments));
  }
  const explicitConstructor = members.some(
    (member) => member instanceof ClassMethodMember && member.name.name === "constructor"
  );
  const name = resolvedName ?? classLike.name?.name ?? "";
  const mode = activeState.decorators;
  // A named class expression has an immutable self binding. Methods of a
  // replaced class must instead close over the final decorated constructor.
  const binding = classLike instanceof ClassStatement && classLike.annotations?.some(item => activeState.expressionTypes?.has(item)) &&
    members.some(member => containsIdentifier(member, classLike.name.name)) ? name : "";
  const classicDefault = mode.experimentalDecorators && classLike instanceof ClassExpression && inferredName === "default"
    ? unusedIdentifierName(classLike, "default_1") : "";
  const legacy = mode.experimentalDecorators && (classLike instanceof ClassStatement || classicDefault)
    ? legacyDecorators(classLike, classicDefault || name, activeState.expressionTypes, emitListElement, !!mode.emitDecoratorMetadata,
        () => mode.helper ??= unusedIdentifierName(mode.root ?? classLike, "__decorate"), resolveJsName, reserveOptionalAssignmentTemp, mode.root)
    : undefined;
  const decorations = mode.experimentalDecorators ? undefined
    : classDecorators(classLike, activeState.expressionTypes, emitListElement, operatorMethodName, binding, inferredName, runtimeBaseName);
  if (decorations && !activeState.decorators.helper) {
    activeState.decorators.helper = unusedIdentifierName(activeState.decorators.root ?? classLike, "$$vexaDecorate");
  }
  const syntheticConstructor = emitClassPrimaryConstructor(
    classLike.primaryConstructorParameters,
    members,
    initBlocks,
    factory ? undefined : classLike.extendsArguments,
    runtimeBaseName !== null,
    decorations
  );
  const initStatements = (): string => initBlocks.flatMap((block) =>
    block.body.body.map((statement) => emitStatement(statement))
  ).join("\n");
  const defaultInitConstructor = !explicitConstructor && !syntheticConstructor && initBlocks.length > 0
    ? classLike.extendsType
      ? `constructor(...args) {\nsuper(...args);\n${initStatements()}\n}`
      : `constructor() {\n${initStatements()}\n}`
    : null;
  const memberLines: string[] = [];
  const initializeInstanceFieldsInPrimaryConstructor = syntheticConstructor !== null &&
    (classLike.primaryConstructorParameters?.length ?? 0) > 0;
  if (decorations) memberLines.push(...decorations.prelude);
  if (syntheticConstructor) memberLines.push(syntheticConstructor);
  if (defaultInitConstructor) memberLines.push(defaultInitConstructor);
  memberLines.push(
    ...members.map((member, memberIndex) => emitClassMember(
      member,
      member instanceof ClassMethodMember && member.name.name === "constructor" ? initBlocks : [],
      initializeInstanceFieldsInPrimaryConstructor &&
        member instanceof ClassFieldMember &&
        member.isStatic !== true &&
        member.computed !== true &&
        (member.initializer !== undefined || decorations?.indices.has(member) === true),
      member instanceof ClassFieldMember && member.autoAccessor
        ? unusedIdentifierName(classLike, `#$$accessor${memberIndex}`) : "",
      decorations,
      legacy?.keys.get(member)
    )),
    ...emitClassDelegateMembers(classLike as ClassStatement, members)
  );
  const extendsClause = runtimeBaseName ? ` extends ${decorations ? decorations.state + ".base" : runtimeBaseName}` : "";
  const internalName = binding ? "" : name;
  if (binding && legacy?.replaceClass) memberLines.unshift(`static { ${name} = this; }`);
  const code = `class${internalName.length > 0 ? ` ${internalName}` : ""}${extendsClause} {${memberLines.length > 0 ? `\n${memberLines.join("\n")}\n` : ""}}`;
  if (legacy) {
    if (classicDefault) {
      return `(() => {\nlet ${classicDefault} = ${code};\n${legacy.calls.join("\n")}\nreturn ${classicDefault};\n})()`;
    }
    const declaration = !legacy.replaceClass ? code
      : binding ? `let ${name};\n${name} = ${code};` : `let ${name} = ${code};`;
    return [declaration, ...legacy.calls].join("\n");
  }
  if (!decorations) return code;
  const definition = binding ? `{ let ${binding}; return ${code}; }` : code;
  const decorated = `${activeState.decorators.helper}(${decorations.arguments}, ${decorations.state} => ${definition})`;
  return classLike instanceof ClassStatement ? `let ${name} = ${decorated};` : decorated;
}

function isAsyncFor(statement: ForStatement): boolean {
  if (statement.isAwait) return true;
  // lowerProgram creates new ForStatement objects but copies firstToken by reference via copyNodeBounds,
  // so we match by firstToken identity rather than node identity.
  if (!statement.firstToken) return false;
  for (const node of activeState.asyncForStatements) {
    if ((node as { firstToken?: unknown }).firstToken === statement.firstToken) return true;
  }
  return false;
}

function containsAwait(root: Node): boolean {
  return someInFunction(root, (node) =>
    node instanceof UnaryExpression && node.operator === "await" || activeState.autoAwaitExpressions.has(node)
  );
}

function emitArrayComprehension(comprehension: ArrayComprehension): string {
  const resultName = unusedIdentifierName(comprehension, nextGeneratedSymbol("$$comprehension"));
  const sourceName = unusedIdentifierName(comprehension, "$$items");
  const source = emitListElement(comprehension.iterable);
  const asynchronous = containsAwait(comprehension.body);
  const filter = comprehension.body instanceof IfStatement && !comprehension.body.elseBranch
    ? comprehension.body
    : undefined;
  const resultExpression = filter?.thenBranch instanceof ExprStatement
    ? filter.thenBranch.expression
    : comprehension.body;
  const append = new ExprStatement(new CallExpression(
    new MemberExpression(new Identifier(resultName), new Identifier("push"), false),
    [resultExpression]
  ));
  const loop = new ForStatement(
    filter ? new IfStatement(filter.condition, append) : append,
    undefined,
    "of",
    comprehension.iterator,
    new Identifier(sourceName)
  );
  // Evaluate the source outside the iterator's scope, including any await.
  const call = `(${asynchronous ? "async " : ""}(${sourceName}) => { const ${resultName} = []; ${emitForStatement(loop)} return ${resultName}; })(${source})`;
  return asynchronous ? `(await ${call})` : call;
}

function emitForStatement(statement: ForStatement): string {
  if (statement.iterationKind && statement.iterator && statement.iterable) {
    const awaitPrefix = isAsyncFor(statement) ? "await " : "";
    if (statement.iterator instanceof Identifier) {
      const iteratorName = (statement.iterator as Identifier).name;
      // A reference to an existing binding is an expression. A fresh shorthand iterator is a declaration.
      if (activeState.sourceLanguage === "typescript" || activeState.expressionTypes?.has(statement.iterator)) {
        return `for ${awaitPrefix}(${iteratorName} ${statement.iterationKind} ${emitListElement(statement.iterable)}) ${emitStatement(statement.body)}`;
      }
      return `for ${awaitPrefix}(const ${iteratorName} of ${emitListElement(statement.iterable)}) ${emitStatement(statement.body)}`;
    }

    const header = emitForIteratorHeader(statement.iterator);
    const iterable = emitListElement(statement.iterable);
    if (statement.iterable instanceof RangeExpression && statement.iterator instanceof VarStatement &&
        statement.iterator.name instanceof Identifier && containsIdentifier(statement.iterable, statement.iterator.name.name)) {
      // Evaluate the source in the outer scope even when the loop shadows a bound.
      const item = unusedIdentifierName(statement, "$$rangeItem");
      return `for ${awaitPrefix}(const ${item} of ${iterable}) { ${header} = ${item}; ${emitStatement(statement.body)} }`;
    }
    return `for ${awaitPrefix}(${header} ${statement.iterationKind} ${iterable}) ${emitStatement(statement.body)}`;
  }

  const initializer = statement.initializer
    ? statement.initializer instanceof VarStatement
      ? `${normalizeVarKind((statement.initializer as VarStatement).declarationKind)} ${emitVarStatementBody(statement.initializer as VarStatement)}`
      : emitExpression(statement.initializer as Expr)
    : "";
  const condition = statement.condition ? emitExpression(statement.condition) : "";
  const update = statement.update ? emitExpression(statement.update) : "";

  return `for (${initializer}; ${condition}; ${update}) ${emitStatement(statement.body)}`;
}


function emitEnumStatement(statement: EnumStatement): string {
  if (statement.declared) {
    return "";
  }

  const name = resolveJsName(statement.name.name);
  const lines: string[] = [`var ${name};`, `(function (${name}) {`];
  let nextNumericValue: number | string = 0;
  const emittedMemberNames = new Set<string>();
  for (const member of statement.members) {
    const memberName = member.name.name;
    if (member.initializer) {
      const initializer = emitEnumInitializerExpression(member.initializer, name, emittedMemberNames);
      if (member.initializer instanceof StringLiteral) {
        lines.push(`  ${name}[${JSON.stringify(memberName)}] = ${initializer};`);
      } else {
        lines.push(`  ${name}[${name}[${JSON.stringify(memberName)}] = ${initializer}] = ${JSON.stringify(memberName)};`);
      }
      if (member.initializer instanceof IntLiteral || member.initializer instanceof CharacterLiteral) {
        nextNumericValue = member.initializer.value + 1;
      } else {
        nextNumericValue = `${name}[${JSON.stringify(memberName)}] + 1`;
      }
      emittedMemberNames.add(memberName);
      continue;
    }
    lines.push(`  ${name}[${name}[${JSON.stringify(memberName)}] = ${nextNumericValue}] = ${JSON.stringify(memberName)};`);
    nextNumericValue = typeof nextNumericValue === "number" ? nextNumericValue + 1 : `${name}[${JSON.stringify(memberName)}] + 1`;
    emittedMemberNames.add(memberName);
  }
  lines.push(`})(${name} || (${name} = {}));`);
  return lines.join("\n");
}

function emitEnumInitializerExpression(expression: Expr, enumName: string, memberNames: ReadonlySet<string>): string {
  switch (expression.kind) {
    case NodeKind.Identifier: {
      const identifier = expression as Identifier;
      return memberNames.has(identifier.name) ? `${enumName}.${identifier.name}` : emitExpression(expression);
    }
    case NodeKind.BinaryExpression: {
      const binary = expression as BinaryExpression;
      if (binary.operator === "\\") {
        return `(${emitEnumInitializerExpression(binary.left, enumName, memberNames)} / ${emitEnumInitializerExpression(binary.right, enumName, memberNames)}) | 0`;
      }
      return `${emitEnumInitializerExpression(binary.left, enumName, memberNames)} ${binary.operator} ${emitEnumInitializerExpression(binary.right, enumName, memberNames)}`;
    }
    case NodeKind.UnaryExpression: {
      const unary = expression as UnaryExpression;
      const spacing = /^[A-Za-z]/.test(unary.operator) ? " " : "";
      return `${unary.operator}${spacing}${emitEnumInitializerExpression(unary.argument, enumName, memberNames)}`;
    }
    case NodeKind.MemberExpression: {
      const member = expression as MemberExpression;
      const objectText = emitEnumInitializerExpression(member.object, enumName, memberNames);
      if (member.computed) {
        return `${objectText}[${emitEnumInitializerExpression(member.property, enumName, memberNames)}]`;
      }
      if (member.property instanceof Identifier) {
        return `${objectText}.${(member.property as Identifier).name}`;
      }
      return `${objectText}.${emitEnumInitializerExpression(member.property, enumName, memberNames)}`;
    }
    default:
      return emitExpression(expression);
  }
}

function exportedDeclarationNames(statement: Statement): string[] {
  if (statement instanceof VarStatement) {
    const variable = statement as VarStatement;
    if (variable.declarations && variable.declarations.length > 0) {
      return variable.declarations.flatMap((declaration) => bindingIdentifiers(declaration.name).map((identifier) => identifier.name));
    }
    return bindingIdentifiers(variable.name).map((identifier) => identifier.name);
  }
  if (statement instanceof FunctionStatement || statement instanceof ClassStatement || statement instanceof EnumStatement) {
    return [(statement as FunctionStatement | ClassStatement | EnumStatement).name.name];
  }
  if (statement instanceof NamespaceStatement) {
    const firstName = (statement as NamespaceStatement).names?.[0];
    return firstName ? [firstName.name] : [];
  }
  return [];
}

function indentEmitted(text: string): string {
  return text.split("\n").map((line) => `  ${line}`).join("\n");
}

function nextGeneratedSymbol(prefix: string): string {
  const symbol = `${prefix}_${activeState.generatedSymbolCounter}`;
  activeState.generatedSymbolCounter += 1;
  return symbol;
}

class OptionalAssignmentTempScopeResult<T> {
  constructor(readonly result: T, readonly temps: string[]) {}
}

function withOptionalAssignmentTempScope<T>(emit: () => T): OptionalAssignmentTempScopeResult<T> {
  activeState.optionalAssignmentTempScopes.push([]);
  try {
    return new OptionalAssignmentTempScopeResult(
      emit(),
      activeState.optionalAssignmentTempScopes[activeState.optionalAssignmentTempScopes.length - 1] ?? []
    );
  } finally {
    activeState.optionalAssignmentTempScopes.pop();
  }
}

function reserveOptionalAssignmentTemp(): string {
  const scope = activeState.optionalAssignmentTempScopes[activeState.optionalAssignmentTempScopes.length - 1];
  let symbol = nextGeneratedSymbol("$$temp");
  if (!scope) return symbol;
  while (scope.includes(symbol)) {
    symbol = nextGeneratedSymbol("$$temp");
  }
  scope.push(symbol);
  return symbol;
}

function emitOptionalAssignmentTempDeclaration(temps: string[]): string {
  return `let ${temps.join(", ")};`;
}

function esmImportBindingToCommonJs(binding: string): string {
  const aliasIndex = binding.indexOf(" as ");
  if (aliasIndex < 0) {
    return binding;
  }
  return `${binding.slice(0, aliasIndex)}: ${binding.slice(aliasIndex + 4)}`;
}

function defaultRequireBinding(target: string): string {
  return `${target} && ${target}.__esModule ? ${target}.default : ${target}`;
}

function commonJsEmitterContext() {
  return {
    rewriteImportPath,
    nextGeneratedSymbol,
    emitExpression: emitDefaultExpression,
    emitStatement,
    commonJsRuntimeExportBindings,
    resolveJsName,
    importedOverloadRuntimeNames,
    importedExtensionRuntimeNames,
    getExtensionPropertyReceiverType: (localName: string) => activeState.extensionProperties.get(localName),
    getExtensionPropertySetterReceiverType: (localName: string) => activeState.extensionPropertySetters.get(localName),
    extensionPropertyRuntimeName,
    extensionPropertySetterRuntimeName,
    isOperatorImportName,
    defaultRequireBinding,
    esmImportBindingToCommonJs
  };
}

function commonJsRuntimeExportBindings(statement: Statement): CommonJsRuntimeExportBinding[] {
  if (statement instanceof VarStatement) {
    const variable = statement as VarStatement;
    if (variable.receiverType && variable.name instanceof Identifier) {
      const runtimeName = extensionPropertyRuntimeName(variable.receiverType.name, variable.name.name);
      const bindings = [{ exportedName: runtimeName, valueExpression: runtimeName }];
      if (variable.accessors?.some((accessor) => accessor.accessorKind === "set")) {
        const setterRuntimeName = extensionPropertySetterRuntimeName(variable.receiverType.name, variable.name.name);
        bindings.push({ exportedName: setterRuntimeName, valueExpression: setterRuntimeName });
      }
      return bindings;
    }
    const declarations: Array<{ name: BindingName; delegate?: Expr | undefined }> = [];
    if (variable.declarations && variable.declarations.length > 0) {
      for (const declaration of variable.declarations) declarations.push(declaration);
    } else {
      declarations.push({ name: variable.name, ...(variable.delegate ? { delegate: variable.delegate } : {}) });
    }
    const declarationBindings: CommonJsRuntimeExportBinding[] = [];
    for (const declaration of declarations) {
      if (!(declaration.name instanceof Identifier) || declaration.delegate) {
        continue;
      }
      const name = resolveJsName(declaration.name.name);
      declarationBindings.push({ exportedName: name, valueExpression: name });
    }
    return declarationBindings;
  }
  if (statement instanceof FunctionStatement) {
    const fn = statement as FunctionStatement;
    if (fn.receiverType) {
      const baseName = fn.operator ? operatorBaseRuntimeName(fn.operator) : fn.name.name;
      const runtimeName = extensionMethodRuntimeName(fn.receiverType.name, baseName, fn.parameters);
      return [{ exportedName: runtimeName, valueExpression: runtimeName }];
    }
    const overloads = activeState.programOverloads.get(fn.name.name);
    const runtimeName = activeState.jsNames.get(fn.name.name)
      ?? (overloads && overloads.length > 1 ? overloadedFunctionName(fn.name.name, fn.parameters) : fn.name.name);
    return [{ exportedName: runtimeName, valueExpression: runtimeName }];
  }
  if (statement instanceof ClassStatement || statement instanceof EnumStatement) {
    const name = resolveJsName((statement as ClassStatement | EnumStatement).name.name);
    return [{ exportedName: name, valueExpression: name }];
  }
  if (statement instanceof NamespaceStatement) {
    const rootName = (statement as NamespaceStatement).names?.[0]?.name;
    return rootName ? [{ exportedName: rootName, valueExpression: rootName }] : [];
  }
  return [];
}

function emitNamespaceStatement(statement: NamespaceStatement): string {
  if (statement.declared || !statement.names || statement.names.length === 0) {
    return "";
  }

  const path = statement.names.map((name) => name.name);
  const root = path[0]!;
  const alias = path.at(-1)!;
  const target = path.join(".");
  const lines: string[] = [`var ${root};`];
  if (path.length > 1) {
    lines.push(`${root} = ${root} || {};`);
    for (let index = 1; index < path.length; index += 1) {
      const current = path.slice(0, index + 1).join(".");
      lines.push(`${current} = ${current} || {};`);
    }
  }
  lines.push(`(function (${alias}) {`);
  for (const child of statement.body.body) {
    if (!(child instanceof ExportStatement)) {
      const emitted = emitStatement(child);
      if (emitted) lines.push(indentEmitted(emitted));
      continue;
    }
    const exported = child as ExportStatement;
    if (exported.declaration) {
      const emitted = emitStatement(exported.declaration);
      if (emitted) lines.push(indentEmitted(emitted));
      for (const name of exportedDeclarationNames(exported.declaration)) {
        lines.push(`  ${alias}.${name} = ${name};`);
      }
    }
    for (const specifier of exported.specifiers ?? []) {
      const local = specifier.local?.name ?? specifier.exported.name;
      lines.push(`  ${alias}.${specifier.exported.name} = ${local};`);
    }
  }
  lines.push(path.length === 1
    ? `})(${root} || (${root} = {}));`
    : `})(${target});`);
  return lines.join("\n");
}

function emitExtensionProperty(property: VarStatement, receiverType: string, prefix: string): string {
  const previousExtensionThis = activeExtensionThis;
  const previousReceiverTypeName = activeExtensionReceiverTypeName;
  activeExtensionThis = true;
  activeExtensionReceiverTypeName = receiverType;
  try {
    if (property.accessors && property.accessors.length > 0) {
      const propertyName = (property.name as Identifier).name;
      const getter = property.accessors.find((accessor) => accessor.accessorKind === "get");
      const setter = property.accessors.find((accessor) => accessor.accessorKind === "set");
      const emittedStatements: string[] = [];
      if (getter) {
        emittedStatements.push(
          `${prefix}const ${extensionPropertyRuntimeName(receiverType, propertyName)} = ($this) => ${emitScopedBlock(getter.body)};`
        );
      }
      if (setter) {
        const setterParameter = setter.parameters[0]
          ? emitFunctionParameters(setter.parameters)
          : "newValue";
        emittedStatements.push(
          `${prefix}const ${extensionPropertySetterRuntimeName(receiverType, propertyName)} = ($this, ${setterParameter}) => ${emitScopedBlock(setter.body)};`
        );
      }
      return emittedStatements.join("\n");
    }
    return `${prefix}const ${extensionPropertyRuntimeName(receiverType, (property.name as Identifier).name)} = ($this) => ${property.initializer ? emitExpression(property.initializer) : "undefined"};`;
  } finally {
    activeExtensionThis = previousExtensionThis;
    activeExtensionReceiverTypeName = previousReceiverTypeName;
  }
}

export function emitStatement(statement: Statement): string {
  switch (statement.kind) {
    case NodeKind.ExportStatement: {
      const exportStatement = statement as ExportStatement;
      if (activeState.moduleFormat === "commonjs") {
        return emitCommonJsExportStatement(exportStatement, commonJsEmitterContext());
      }
      if (exportStatement.typeOnly) {
        return "";
      }
      if (exportStatement.exportAll) {
        if (!exportStatement.from) {
          return "";
        }
        const namespaceClause = exportStatement.namespaceExport ? ` as ${exportStatement.namespaceExport.name}` : "";
        return `export *${namespaceClause} from ${JSON.stringify(rewriteImportPath(exportStatement.from.value))};`;
      }
      if (exportStatement.namespaceExport) {
        return "";
      }
      if (exportStatement.specifiers) {
        const names = exportStatement.specifiers
          .map((specifier) => {
            // `@JsName` renames the local binding; keep the public exported name
            // stable and point the export at the renamed local when they differ.
            const localName = exportStatement.from ? (specifier.local ?? specifier.exported).name : resolveJsName((specifier.local ?? specifier.exported).name);
            return localName === specifier.exported.name ? specifier.exported.name : `${localName} as ${specifier.exported.name}`;
          })
          .join(", ");
        const fromClause = exportStatement.from ? ` from ${JSON.stringify(rewriteImportPath(exportStatement.from.value))}` : "";
        return `export { ${names} }${fromClause};`;
      }
      if (!exportStatement.declaration) {
        return "";
      }
      if (exportStatement.isDefault && exportStatement.declaration instanceof ExprStatement) {
        return `export default ${emitDefaultExpression(exportStatement.declaration.expression)};`;
      }
      const declaration = exportStatement.declaration;
      if (!exportStatement.isDefault && declaration instanceof VarStatement && declaration.receiverType) {
        return emitExtensionProperty(declaration, declaration.receiverType.name, "export ");
      }
      const emitted = emitStatement(exportStatement.declaration);
      if (!emitted) {
        return "";
      }
      if (exportStatement.isDefault && exportStatement.declaration instanceof ClassStatement && emitted.startsWith("let ")) {
        return `${emitted}\nexport default ${resolveJsName(exportStatement.declaration.name.name)};`;
      }
      return exportStatement.isDefault ? `export default ${emitted}` : `export ${emitted}`;
    }
    case NodeKind.ImportStatement: {
      const importStatement = statement as ImportStatement;
      if (activeState.moduleFormat === "commonjs") {
        return emitCommonJsImportStatement(importStatement, commonJsEmitterContext());
      }
      if (importStatement.typeOnly) {
        return "";
      }
      const source = JSON.stringify(rewriteImportPath(importStatement.from.value));
      if (importStatement.sideEffectOnly) {
        return `import ${source};`;
      }
      const clauses: string[] = [];
      if (importStatement.defaultImport) {
        clauses.push(importStatement.defaultImport.name);
      }
      const namedImports: string[] = [];
      for (const specifier of importStatement.specifiers) {
        if (specifier.typeOnly) {
          continue;
        }
        const localName = specifier.local?.name ?? specifier.imported.name;
        const overloadRuntimeNames = importedOverloadRuntimeNames(specifier.imported.name, localName);
        if (overloadRuntimeNames.length > 0) {
          namedImports.push(...overloadRuntimeNames);
          continue;
        }

        const extensionRuntimeNames = importedExtensionRuntimeNames(specifier.imported.name);
        if (extensionRuntimeNames.length > 0) {
          namedImports.push(...extensionRuntimeNames);
          continue;
        }

        const receiverType = activeState.extensionProperties.get(localName);
        if (receiverType) {
          const importedName = extensionPropertyRuntimeName(receiverType, specifier.imported.name);
          namedImports.push(specifier.local ? `${importedName} as ${specifier.local.name}` : importedName);
          const setterReceiverType = activeState.extensionPropertySetters.get(localName);
          if (setterReceiverType) {
            namedImports.push(extensionPropertySetterRuntimeName(setterReceiverType, specifier.imported.name));
          }
          continue;
        }

        if (!isOperatorImportName(specifier.imported.name)) {
          namedImports.push(specifier.local ? `${specifier.imported.name} as ${specifier.local.name}` : specifier.imported.name);
        }
      }
      const hadOperatorImport = importStatement.specifiers.some((specifier) => !specifier.typeOnly && isOperatorImportName(specifier.imported.name));
      if (importStatement.namespaceImport) {
        clauses.push(`* as ${importStatement.namespaceImport.name}`);
      } else if (namedImports.length > 0) {
        clauses.push(`{ ${namedImports.join(", ")} }`);
      }
      if (clauses.length === 0) {
        // Operator-only import without cross-file declaration context: keep the
        // side-effecting load so bundled/local-module emission keeps working.
        return hadOperatorImport ? `import ${source};` : "";
      }
      return `import ${clauses.join(", ")} from ${source};`;
    }
    case NodeKind.VarStatement: {
      const property = statement as VarStatement;
      if (property.receiverType) {
        return emitExtensionProperty(property, property.receiverType.name, "");
      }
      return emitVarStatement(property);
    }
    case NodeKind.EnumStatement:
      return emitEnumStatement(statement as EnumStatement);
    case NodeKind.FunctionStatement: {
      const fn = statement as FunctionStatement;
      if (fn.declared || fn.missingBody) {
        return "";
      }
      if (fn.receiverType) {
        // Extension methods/operators are emitted as standalone receiver-mangled
        // functions whose first parameter is the receiver (`$this`). Implicit
        // member references and `this` inside the body resolve to `$this`.
        const baseName = fn.operator ? operatorBaseRuntimeName(fn.operator) : fn.name.name;
        const emittedName = extensionMethodRuntimeName(fn.receiverType.name, baseName, fn.parameters);
        const visibleParameters = emitFunctionParameters(fn.parameters);
        const parameterList = visibleParameters.length > 0 ? `$this, ${visibleParameters}` : "$this";
        const previousExtensionThis = activeExtensionThis;
        const previousReceiverTypeName = activeExtensionReceiverTypeName;
        activeExtensionThis = true;
        activeExtensionReceiverTypeName = fn.receiverType.name;
        try {
          return withVariableDelegateShadows<string>(
            functionParameterBindingNames(fn.parameters),
            () => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""} ${emittedName}(${parameterList}) ${emitScopedBlock(fn.body)}`
          );
        } finally {
          activeExtensionThis = previousExtensionThis;
          activeExtensionReceiverTypeName = previousReceiverTypeName;
        }
      }
      const overloads = activeState.programOverloads.get(fn.name.name);
      const emittedName = activeState.jsNames.get(fn.name.name)
        ?? (overloads && overloads.length > 1 ? overloadedFunctionName(fn.name.name, fn.parameters) : fn.name.name);
      return withVariableDelegateShadows<string>(
        functionParameterBindingNames(fn.parameters),
        () => `${asyncEmitPrefix(fn.async, fn.sync)}function${fn.generator === true ? "*" : ""} ${emittedName}(${emitFunctionParameters(fn.parameters)}) ${emitScopedBlock(fn.body)}`
      );
    }
    case NodeKind.ClassStatement: {
      const classStatement = statement as ClassStatement;
      const foreignLibrary = foreignLibraryForClass(classStatement);
      if (foreignLibrary) {
        return emitForeignLibraryClass(classStatement, resolveJsName(classStatement.name.name));
      }
      if (foreignStructForClass(classStatement)) {
        return emitForeignStructClass(classStatement, resolveJsName(classStatement.name.name));
      }
      if (classStatement.declared) {
        return "";
      }
      return emitClassLike(classStatement, resolveJsName(classStatement.name.name));
    }
    case NodeKind.NamespaceStatement:
      return emitNamespaceStatement(statement as NamespaceStatement);
    case NodeKind.InterfaceStatement:
    case NodeKind.TypeAliasStatement:
      return "";
    case NodeKind.ExprStatement: {
      const expression = (statement as ExprStatement).expression;
      const emitted = emitExpression(expression, 0, "left", true);
      return shouldWrapExpressionStatement(expression) ? `(${emitted});` : `${emitted};`;
    }
    case NodeKind.EmptyStatement:
      return ";";
    case NodeKind.DebuggerStatement:
      return "debugger;";
    case NodeKind.BlockStatement:
      return emitBlock(statement as BlockStatement);
    case NodeKind.WhileStatement: {
      const whileStatement = statement as WhileStatement;
      return `while (${emitExpression(whileStatement.condition)}) ${emitStatement(whileStatement.body)}`;
    }
    case NodeKind.WithStatement: {
      const withStatement = statement as WithStatement;
      return `with (${emitExpression(withStatement.object)}) ${emitStatement(withStatement.body)}`;
    }
    case NodeKind.LabeledStatement: {
      const labeled = statement as LabeledStatement;
      return `${labeled.label.name}: ${emitStatement(labeled.body)}`;
    }
    case NodeKind.DoWhileStatement: {
      const doWhileStatement = statement as DoWhileStatement;
      return `do ${emitStatement(doWhileStatement.body)} while (${emitExpression(doWhileStatement.condition)});`;
    }
    case NodeKind.ForStatement:
      return emitForStatement(statement as ForStatement);
    case NodeKind.IfStatement: {
      const ifStatement = statement as IfStatement;
      if (ifStatement.elseBranch) {
        return `if (${emitExpression(ifStatement.condition)}) ${emitStatement(ifStatement.thenBranch)} else ${emitStatement(ifStatement.elseBranch)}`;
      }
      return `if (${emitExpression(ifStatement.condition)}) ${emitStatement(ifStatement.thenBranch)}`;
    }
    case NodeKind.SwitchStatement: {
      const switchStatement = statement as SwitchStatement;
      const cases: string = switchStatement.cases
        .map((switchCase): string => {
          const head = switchCase.test
            ? `case ${emitExpression(switchCase.test)}:`
            : "default:";
          const body: string = switchCase.consequent.map((consequent) => emitStatement(consequent)).join("\n");
          return `${head}${body.length > 0 ? `\n${body}` : ""}`;
        })
        .join("\n");
      return `switch (${emitExpression(switchStatement.discriminant)}) {${cases.length > 0 ? `\n${cases}\n` : ""}}`;
    }
    case NodeKind.ReturnStatement: {
      const returnStatement = statement as ReturnStatement;
      if (returnStatement.expression) {
        return `return ${emitExpression(returnStatement.expression)};`;
      }
      return "return;";
    }
    case NodeKind.ThrowStatement: {
      const throwStatement = statement as ThrowStatement;
      return `throw ${emitExpression(throwStatement.expression)};`;
    }
    case NodeKind.TryStatement: {
      const tryStatement = statement as TryStatement;
      const tryPart = `try ${emitBlock(tryStatement.tryBlock)}`;
      const catchPart = tryStatement.catchClause
        ? tryStatement.catchClause.parameter
          ? ` catch (${emitBindingName(tryStatement.catchClause.parameter)}) ${emitBlock(tryStatement.catchClause.body)}`
          : ` catch ${emitBlock(tryStatement.catchClause.body)}`
        : "";
      const finallyPart = tryStatement.finallyBlock
        ? ` finally ${emitBlock(tryStatement.finallyBlock)}`
        : "";
      return `${tryPart}${catchPart}${finallyPart}`;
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
      if (fn.operator) {
        const emittedName = extensionMethodRuntimeName(fn.receiverType.name, operatorBaseRuntimeName(fn.operator), fn.parameters);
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
        const emittedName = extensionMethodRuntimeName(fn.receiverType.name, fn.name.name, fn.parameters);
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
          emittedName: operatorMethodName(operatorMember.operator!, operatorMember.parameters),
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
    const emittedName = overloadedFunctionName(name, fn.parameters);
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

function collectEmitProgramRuntimeContext(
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
        importedOverloadAliases.push({ importedName: specifier.imported.name, localName });
        const origin = options.importedSymbols?.get(localName)?.declarationOrigin;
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

export function createEmitProgramRuntimeContext(
  contextProgram: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  options: EmitOptions = {},
  baseSeed?: EmitProgramRuntimeSeed
): EmitProgramRuntimeContext {
  return collectEmitProgramRuntimeContext(contextProgram, expressionTypes, options, baseSeed);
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

function emitWithDecoratorRuntime(statement: Statement): string {
  const code = emitStatement(statement);
  const state = activeState.decorators;
  if (!state.helper || state.emitted) return code;
  state.emitted = true;
  const helper = state.experimentalDecorators
    ? legacyDecoratorRuntime.trimEnd().split("__decorate").join(state.helper)
    : `function ${state.helper}${decoratorRuntime.trimEnd()}`;
  return `${helper}\n${code}`;
}

export function emitProgramStatementPairs(
  program: Program,
  expressionTypes?: ReadonlyMap<Node, AnalysisType>,
  contextProgram: Program = program,
  implicitReceiverIdentifiers: ReadonlySet<Node> = new Set(),
  autoAwaitExpressions: ReadonlySet<Node> = new Set(),
  runtimeContext: EmitProgramRuntimeContext = createEmitProgramRuntimeContext(contextProgram, expressionTypes),
  staticImplicitReceiverIdentifiers: ReadonlyMap<Node, string> = new Map(),
  implicitReceiverExtensionIdentifiers: ReadonlyMap<Node, string> = new Map(),
  asyncForStatements: ReadonlySet<Node> = new Set(),
  receiverLambdas: ReadonlyMap<Node, ReceiverLambdaInfo> = new Map()
): EmittedProgramStatement[] {
  const saved = activeState;
  activeState = {
    programOverloads: runtimeContext.overloads,
    operators: runtimeContext.operators,
    extensionMethods: runtimeContext.extensionMethods,
    extensionProperties: runtimeContext.extensionProperties,
    extensionPropertySetters: runtimeContext.extensionPropertySetters,
    classNames: runtimeContext.classNames,
    foreignStructNames: runtimeContext.foreignStructNames,
    interfaceNames: runtimeContext.interfaceNames,
    interfaceMembers: runtimeContext.interfaceMembers,
    constructableOnlyNames: runtimeContext.constructableOnlyNames,
    runtimeConstructorNames: runtimeContext.runtimeConstructorNames,
    moduleObjectNames: runtimeContext.moduleObjectNames,
    parameterNames: runtimeContext.parameterNames,
    javaScriptImplementations: runtimeContext.javaScriptImplementations,
    jsNames: runtimeContext.jsNames,
    variableDelegateDeclarations: runtimeContext.variableDelegateDeclarations,
    variableDelegates: new Map(),
    enumInfos: runtimeContext.enumInfos,
    importedExtensionRuntimeNames: runtimeContext.importedExtensionRuntimeNames,
    implicitReceiverIdentifiers,
    staticImplicitReceiverIdentifiers,
    implicitReceiverExtensionIdentifiers,
    receiverLambdas,
    expressionTypes,
    autoAwaitExpressions,
    asyncForStatements,
    sourceLanguage: runtimeContext.sourceLanguage,
    moduleFormat: runtimeContext.moduleFormat,
    rewriteImportExtensions: runtimeContext.rewriteImportExtensions,
    decorators: { root: program, ...decoratorOptions(runtimeContext) },
    jsxFactory: runtimeContext.jsxFactory,
    jsxFragmentFactory: runtimeContext.jsxFragmentFactory,
    generatedSymbolCounter: 0,
    optionalAssignmentTempScopes: []
  };
  try {
    const scope = withVariableDelegateScope(program.body, () =>
      withOptionalAssignmentTempScope<EmittedProgramStatement[]>(() => program.body.map((statement): EmittedProgramStatement => ({
        statement,
        emitted: emitWithDecoratorRuntime(statement)
      })))
    );
    const emittedStatements = scope.result;
    const temps = scope.temps;
    if (temps.length === 0) {
      return emittedStatements;
    }
    const declarationStatement: VarStatement = new VarStatement("let", new Identifier(temps[0] ?? "$$temp_0"), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, temps.map((name) => new VarDeclarator(new Identifier(name))));
    return [
      {
        statement: declarationStatement,
        emitted: emitOptionalAssignmentTempDeclaration(temps)
      },
      ...emittedStatements
    ];
  } finally {
    activeState = saved;
  }
}
