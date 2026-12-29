import { ArrayType, BuiltinType, FunctionType, NamedType, ObjectType, UnionType } from "../analysis/types";
import {
  AnnotationStatement, ArrowFunctionExpression, CallExpression, ClassMethodMember, FunctionExpression,
  FunctionStatement, Identifier, MemberExpression, NamedArgument, NewExpression, NodeKind, VarDeclarator, VarStatement
} from "compiler/syntax/ast";
import type { BlockStatement, Expr, IfStatement, Node, Program, ReturnStatement, Statement } from "compiler/syntax/ast";
import { childNodes } from "compiler/syntax/traversal";
import type { SourcePosition } from "compiler/lexer/tokenizer";
import type { Analysis } from "compiler/analysis/Analysis";
import type { AnalysisType } from "compiler/analysis/types";
import { typeToString } from "compiler/analysis/types";
import { parseFunctionTypeAnnotation, parseTypeNameShape, splitTopLevelTypeText } from "compiler/analysis/typeNames";

import type { InlayHint, Range } from "vscode-languageserver/node.js";
import {
  createClassResolverCache,
  resolveCallableSignature,
  resolveConstructorSignature,
  resolveExpressionTypeName,
  type ClassResolverOptions
} from "./classResolver";

const InlayHintKind = {
  Type: 1,
  Parameter: 2
} as const;

function unwrapPromiseTypeForDisplay(type: AnalysisType): AnalysisType {
  const seen = new Set<AnalysisType>();
  let current = type;
  while (
    current instanceof NamedType &&
    (current.name === "Promise" || current.name === "PromiseLike") &&
    current.typeArguments &&
    current.typeArguments.length > 0
  ) {
    if (seen.has(current)) {
      break;
    }
    seen.add(current);
    current = current.typeArguments[0]!;
  }
  return current;
}

// Keep the full type in hover. An inline expansion can exceed the file itself.
function compactInlayType(name: string): string {
  if (name.length <= 60) return name;
  const alternatives = splitTopLevelTypeText(name, "|");
  if (alternatives.length > 4) return alternatives.slice(0, 4).map(part => part.trim()).join(" | ") + " | …";
  if (name.length <= 80) return name;
  const parsed = parseTypeNameShape(name);
  if (parsed.typeArguments.length && /^[a-zA-Z_$][\w$]*$/.test(parsed.baseName)) return parsed.baseName + "<…>";
  if (name.startsWith("{") && name.endsWith("}")) {
    const fields = splitTopLevelTypeText(name.slice(1, -1), ",");
    const labels = fields.slice(0, 3).map(field => field.split(":")[0]!.trim().replace(/^readonly /, "").replace(/\?$/, ""));
    if (fields.length > 3) labels.push("…");
    return "{ " + labels.join(", ") + " }";
  }
  return name;
}

async function inlayValueType(
  expression: Expr, analysis: Analysis, ast: Program, options: ClassResolverOptions
): Promise<string | null> {
  // A symbol can represent multiple overloads. Its printed signature cannot
  // distinguish an overload separator from a union in the return type.
  const type = analysis.getExpressionType(expression);
  if (!type) return null;
  if (expression instanceof NewExpression && expression.typeArguments?.length &&
      expression.callee instanceof Identifier && type instanceof NamedType && type.name === expression.callee.name) {
    return `${type.name}<${expression.typeArguments.map(arg => arg.name).join(", ")}>`;
  }
  const awaited = analysis.getAutoAwaitExpressions().has(expression);
  if (awaited && expression instanceof CallExpression) {
    const callee = expression.callee;
    const token = (callee instanceof MemberExpression ? callee.property : callee).firstToken;
    if (token) {
      const { line, column } = token.range.start;
      const resolution = analysis.getSelectedCallResolutionAt(line, column);
      const signature = analysis.getSymbolAt(line, column)?.symbol.valueType;
      if (resolution && signature && !resolution.overload.typeParameters?.length) {
        // Preserve the published alias of an auto-awaited result. Only unwrap
        // actual Promise types, leaving other unions to the checker.
        const overload = splitTopLevelTypeText(signature, "|")[resolution.overloadIndex];
        const annotation = overload && parseFunctionTypeAnnotation(overload)?.returnTypeName;
        if (annotation) {
          let current = parseTypeNameShape(annotation);
          while ((current.baseName === "Promise" || current.baseName === "PromiseLike") && current.typeArguments.length === 1) {
            const inner = current.typeArguments[0]!;
            if (/^[A-Za-z_$][\w$]*$/.test(inner)) return inner;
            current = parseTypeNameShape(inner);
          }
        }
      }
    }
  }
  const resolved = typeToString(awaited ? unwrapPromiseTypeForDisplay(type) : type);
  if (!awaited && resolved.length > 80 && resolved.startsWith("{") && expression instanceof CallExpression) {
    const signature = await resolveCallableSignature(expression.callee, analysis, ast, options);
    const declared = signature?.returnTypeName;
    if (declared && declared.includes("<") && !declared.startsWith("{")) return declared;
  }
  return resolved;
}

function inRange(
  line: number,
  character: number,
  range: Range
): boolean {
  if (line < range.start.line || line > range.end.line) {
    return false;
  }
  if (line === range.start.line && character < range.start.character) {
    return false;
  }
  if (line === range.end.line && character > range.end.character) {
    return false;
  }
  return true;
}

export async function pickFunctionReturnTypeFromBody(
  body: Statement[],
  analysis: Analysis,
  ast: Program,
  options: ClassResolverOptions
): Promise<string | null> {
  const returnTypes: string[] = [];

  const consider = (typeName: string | null): void => {
    if (!typeName || typeName === "unknown") {
      return;
    }
    for (const branch of splitTopLevelTypeText(typeName, "|")) {
      const normalized = branch.trim();
      if (normalized && !returnTypes.includes(normalized)) {
        returnTypes.push(normalized);
      }
    }
  };

  const visitStatement = async (statement: Statement): Promise<void> => {
    switch (statement.kind) {
      case NodeKind.ReturnStatement:
        consider(
          (statement as ReturnStatement).expression
            ? await resolveExpressionTypeName((statement as ReturnStatement).expression!, analysis, ast, options)
            : "undefined"
        );
        return;
      case NodeKind.BlockStatement:
        for (const child of (statement as BlockStatement).body) {
          await visitStatement(child);
        }
        return;
      case NodeKind.IfStatement:
        await visitStatement((statement as IfStatement).thenBranch);
        if ((statement as IfStatement).elseBranch) {
          await visitStatement((statement as IfStatement).elseBranch!);
        }
        return;
      case NodeKind.WhileStatement:
      case NodeKind.WithStatement:
      case NodeKind.LabeledStatement:
      case NodeKind.DoWhileStatement:
      case NodeKind.ForStatement:
      case NodeKind.SwitchStatement:
      case NodeKind.TryStatement:
        return;
      case NodeKind.FunctionStatement:
      case NodeKind.ClassStatement:
        return;
      default:
        return;
    }
  };

  for (const statement of body) {
    await visitStatement(statement);
  }

  if (returnTypes.length === 0) {
    return null;
  }
  return returnTypes.join(" | ");
}

// A union member is safe to label only when every branch agrees on the names.
async function inlayParameters(
  call: CallExpression | NewExpression,
  analysis: Analysis,
  ast: Program,
  options: ClassResolverOptions
): Promise<string[]> {
  const callee = call.callee;
  if (call instanceof CallExpression && (callee instanceof MemberExpression || callee instanceof Identifier)) {
    const member = callee instanceof MemberExpression ? callee : undefined;
    const receiver = member && analysis.getExpressionType(member.object);
    const callable = analysis.getExpressionType(callee);
    if (receiver instanceof NamedType || receiver instanceof ArrayType || receiver instanceof UnionType) {
      const overloads = callable instanceof UnionType ? callable.types : [callable];
      const first = overloads[0];
      if (first instanceof FunctionType && overloads.every(candidate =>
        candidate instanceof FunctionType && !candidate.parameters[0]?.receiver &&
        candidate.parameters.length === first.parameters.length &&
        candidate.parameters.every((parameter, i) => parameter.name === first.parameters[i]?.name)
      )) {
        return first.parameters.map(parameter => parameter.name);
      }
      if (receiver instanceof UnionType) return [];
    }
    const token = (member?.property ?? callee).firstToken;
    if (token) {
      const { line, column } = token.range.start;
      const selected = analysis.getSelectedCallResolutionAt(line, column)?.overload;
      if (selected && !selected.parameters[0]?.receiver) {
        const method = callable instanceof UnionType && (receiver instanceof ArrayType ||
          (receiver instanceof NamedType && receiver.typeArguments?.length));
        const callableObject = callable instanceof NamedType && !selected.typeParameters?.length &&
          (receiver || selected.returnType instanceof BuiltinType);
        const genericProperty = receiver instanceof ObjectType && selected.typeParameters?.length;
        if (method || callableObject || genericProperty) return selected.parameters.map(parameter => parameter.name);
      }
    }
  }
  const signature = call instanceof NewExpression
    ? await resolveConstructorSignature(callee, analysis, ast, options)
    : await resolveCallableSignature(callee, analysis, ast, options);
  return signature?.parameters.map(parameter => parameter.name) ?? [];
}

export interface InlayHintsEnabledOptions {
  parameters?: boolean;
  types?: boolean;
}

export async function createInlayHints(
  ast: Program,
  analysis: Analysis,
  range: Range,
  options: ClassResolverOptions = {},
  enabledOptions: InlayHintsEnabledOptions = {}
): Promise<InlayHint[]> {
  const hints: InlayHint[] = [];
  const showParameters = enabledOptions.parameters !== false;
  const showTypes = enabledOptions.types !== false;
  const resolverOptions: ClassResolverOptions = {
    ...options,
    classResolverCache: options.classResolverCache ?? createClassResolverCache()
  };

  if (!showParameters && !showTypes) return hints;

  function add(point: SourcePosition, label: string, kind: 1 | 2): void {
    const { line, column: character } = point;
    if (inRange(line, character, range)) hints.push({ position: { line, character }, label, kind });
  }

  function pushType(point: SourcePosition | undefined, type: string | null): void {
    if (point && type && type !== "unknown" && type !== "any") add(point, `: ${compactInlayType(type)}`, InlayHintKind.Type);
  }

  async function pushSignature(node: FunctionStatement | ClassMethodMember): Promise<void> {
    for (const parameter of node.parameters) {
      if (!parameter.typeAnnotation && parameter.defaultValue) {
        pushType(parameter.name.lastToken?.range.end,
          await resolveExpressionTypeName(parameter.defaultValue, analysis, ast, resolverOptions));
      }
    }
    if (!node.returnType) {
      const returned = await pickFunctionReturnTypeFromBody(node.body.body, analysis, ast, resolverOptions);
      const point = node.parametersCloseParen?.range.end ?? node.name.lastToken?.range.end;
      if (returned) pushType(point, node.async ? `Promise<${returned}>` : returned);
    }
  }

  async function pushArguments(call: CallExpression | NewExpression): Promise<void> {
    let names: string[] | undefined;
    let position = 0;
    for (const argument of call.args ?? []) {
      if (argument instanceof NamedArgument) continue;
      const start = argument.firstToken?.range.start;
      const index = position++;
      if (!start || !inRange(start.line, start.column, range)) continue;
      names ??= await inlayParameters(call, analysis, ast, resolverOptions);
      if (!names.length) return;
      if (names[index]) add(start, `${names[index]}: `, InlayHintKind.Parameter);
    }
  }

  const visited = new WeakSet<Node>();
  async function visit(node: Node): Promise<void> {
    if (visited.has(node)) return;
    visited.add(node);
    if (node instanceof ArrowFunctionExpression || node instanceof FunctionExpression || node instanceof AnnotationStatement) return;

    if (showTypes) {
      if (node instanceof VarDeclarator || (node instanceof VarStatement && !node.declarations?.length)) {
        if (!node.typeAnnotation && node.initializer) {
          pushType(node.name.lastToken?.range.end, await inlayValueType(node.initializer, analysis, ast, resolverOptions));
        }
      } else if (node instanceof ClassMethodMember || (node instanceof FunctionStatement && !node.declared && !node.missingBody)) {
        await pushSignature(node);
      }
    }

    // Grouped declarations repeat the first initializer on the parent.
    const children = node instanceof VarStatement && node.declarations?.length ? node.declarations : childNodes(node);
    for (const child of children) await visit(child);

    if (showParameters && (node instanceof CallExpression || node instanceof NewExpression)) await pushArguments(node);
  }

  await visit(ast);
  return hints;
}
