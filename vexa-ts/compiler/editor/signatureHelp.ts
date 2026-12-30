import { ArrowFunctionExpression, CallExpression, ExportStatement, FunctionExpression, Identifier, ImportStatement, MemberExpression, NewExpression } from "compiler/syntax/ast";
import type { AnnotationApplication, AnnotationStatement, Expr, FunctionStatement, Node, Program, Statement } from "compiler/syntax/ast";
import { TokenType } from "compiler/lexer/tokenizer";
import type { Analysis } from "compiler/analysis/Analysis";
import { type AnalysisType, declaredParameterType, FunctionType, typeToString, UnionType } from "compiler/analysis/types";

import { declarationIndexForStatements } from "compiler/analysis/declarationIndex";
import { programAnnotationApplications } from "compiler/syntax/annotations";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { findMatchingTypeDelimiter, findTopLevelTypeCharacter, parseFunctionTypeAnnotation, splitTopLevelDelimitedTypeText, splitTopLevelTypeText } from "compiler/analysis/typeNames";
import type { SignatureHelp, SignatureInformation } from "vscode-languageserver/node.js";
import {
  getEcmaScriptRuntimeProgram,
  getVexaScriptRuntimeProgram
} from "compiler/runtime/ecmascriptDeclarations";
import {
  resolveCallableSignatures,
  resolveConstructorSignature,
  type ClassResolverOptions
} from "./classResolver";
import {
  readDocumentationForSymbol,
  readDocumentationFromNamedNode
} from "./documentation";
import { formatParameterLabel } from "./functionTypeDisplay";
import { uriToFilePath } from "./importFixes";
import { getNodeModuleTypings } from "compiler/modulegraph/packageTypes";
import { findBestMatch } from "./nodeSearch";
import { resolveCursorTarget, type CursorTarget } from "./navigation";
import { comparePosition, containsPosition, nodeRange, rangeSize, type NodeRange, type Position } from "./ranges";
import { collectAmbientFunctionStatements, findAmbientModuleReceiverCandidates } from "./crossFileContext";
import { detectAmbientExportEqualsName, findAmbientNamespaceBody } from "compiler/modulegraph/ambientTypes";
import { findBaseConstructorInvocation } from "./baseConstructorInvocation";

interface InvocationContext {
  callee: Expr;
  arguments: Expr[];
  range: NodeRange;
  activeParameter: number;
  isNewExpression: boolean;
  isBaseConstructor: boolean;
}

interface AnnotationInvocationContext {
  annotation: AnnotationApplication;
  range: NodeRange;
  activeParameter: number;
}

function argumentIndexAtPosition(argumentsList: Expr[], position: Position): number {
  if (argumentsList.length === 0) {
    return 0;
  }

  let active = 0;
  for (let i = 0; i < argumentsList.length; i += 1) {
    const argument = argumentsList[i]!;
    const argStart = argument.firstToken
      ? {
          line: argument.firstToken.range.start.line,
          character: argument.firstToken.range.start.column
        }
      : undefined;
    const argEnd = argument.lastToken
      ? {
          line: argument.lastToken.range.end.line,
          character: argument.lastToken.range.end.column
        }
      : undefined;

    if (argStart && comparePosition(position, argStart) < 0) {
      return i;
    }

    if (argEnd && comparePosition(position, argEnd) <= 0) {
      return i;
    }

    active = i + 1;
  }

  return active;
}

function invocationContextForNode(
  position: Position,
  callee: Expr,
  argumentsList: Expr[],
  node: Node,
  isNewExpression: boolean
): InvocationContext | null {
  const range = nodeRange(node);
  if (!range || !containsPosition(range, position)) {
    return null;
  }

  if (callee.lastToken) {
    const calleeEnd: Position = {
      line: callee.lastToken.range.end.line,
      character: callee.lastToken.range.end.column
    };
    if (comparePosition(position, calleeEnd) <= 0) {
      return null;
    }
  }

  for (const argument of argumentsList) {
    if (!(argument instanceof ArrowFunctionExpression) && !(argument instanceof FunctionExpression)) {
      continue;
    }
    const bodyRange = nodeRange(argument.body);
    if (bodyRange && containsPosition(bodyRange, position)) {
      return null;
    }
  }

  const closeToken = node.lastToken as {
    type?: TokenType;
    value?: string;
    range: {
      start: { line: number; column: number };
      end: { line: number; column: number };
    };
  } | undefined;
  if (closeToken?.type === TokenType.SYMBOL && closeToken.value === ")") {
    const closeParenEnd: Position = {
      line: closeToken.range.end.line,
      character: closeToken.range.end.column
    };
    if (comparePosition(position, closeParenEnd) >= 0) {
      return null;
    }
  }

  return {
    callee,
    arguments: argumentsList,
    range,
    activeParameter: argumentIndexAtPosition(argumentsList, position),
    isNewExpression,
    isBaseConstructor: false
  };
}

function findInvocationContext(program: Program, line: number, character: number): InvocationContext | null {
  const position: Position = { line, character };
  const ordinary = findBestMatch(program, (node) => {
    if (!(node instanceof CallExpression) && !(node instanceof NewExpression)) {
      return null;
    }
    const callLike = node as CallExpression | NewExpression;
    const context = invocationContextForNode(
      position,
      callLike.callee,
      callLike.args ?? [],
      node,
      node instanceof NewExpression
    );
    return context ? { size: rangeSize(context.range), value: context } : null;
  });
  const base = findBaseConstructorInvocation(program, position, "arguments");
  if (!base) return ordinary;
  const baseContext: InvocationContext = {
    callee: base.callee,
    arguments: base.arguments,
    range: base.range,
    activeParameter: base.activeParameter,
    isNewExpression: false,
    isBaseConstructor: true
  };
  return !ordinary || rangeSize(base.range) <= rangeSize(ordinary.range) ? baseContext : ordinary;
}

function findAnnotationInvocationContext(program: Program, line: number, character: number): AnnotationInvocationContext | null {
  const position: Position = { line, character };
  let best: AnnotationInvocationContext | null = null;
  for (const annotation of programAnnotationApplications(program)) {
    const range = nodeRange(annotation);
    if (!range || !containsPosition(range, position)) {
      continue;
    }
    const candidate: AnnotationInvocationContext = {
      annotation,
      range,
      activeParameter: argumentIndexAtPosition(annotation.args, position)
    };
    if (!best || rangeSize(candidate.range) <= rangeSize(best.range)) {
      best = candidate;
    }
  }
  return best;
}

export function hasSignatureHelpContext(program: Program, line: number, character: number): boolean {
  return findAnnotationInvocationContext(program, line, character) !== null
    || findInvocationContext(program, line, character) !== null;
}


function toFunctionType(type: AnalysisType | undefined): FunctionType | null {
  if (!type || !(type instanceof FunctionType)) {
    return null;
  }
  return type;
}

function signatureInfosFromAnalysisType(
  name: string,
  type: AnalysisType | undefined,
  documentation?: string
): SignatureInformation[] {
  if (!type) {
    return [];
  }

  if (type instanceof FunctionType) {
    const declaration = type.methodOrigin?.declaration;
    const methodDocumentation = declaration ? readDocumentationFromNamedNode(declaration) : documentation;
    return [signatureInfoFromResolved({
      name,
      parameters: type.parameters.map((parameter, index) => ({
        name: parameter.name,
        typeName: declaredParameterType(type, index) ?? typeToString(parameter.type),
        optional: parameter.optional === true,
        rest: parameter.rest === true
      })),
      returnTypeName: typeToString(type.returnType),
      ...(methodDocumentation ? { documentation: methodDocumentation } : {})
    })];
  }

  if (type instanceof UnionType) {
    const signatures = type.types.flatMap((candidate) => signatureInfosFromAnalysisType(name, candidate, documentation));
    return signatures;
  }

  return [];
}

function signatureInfoFromResolved(resolved: { name: string; parameters: { name: string; typeName: string; optional?: boolean; rest?: boolean }[]; returnTypeName: string; documentation?: string }): SignatureInformation {
  const parameters = resolved.parameters.map((p) => ({ label: formatParameterLabel(p) }));
  const label = `${resolved.name}(${parameters.map((p) => p.label).join(", ")}): ${resolved.returnTypeName}`;
  return { label, parameters, ...(resolved.documentation ? { documentation: resolved.documentation } : {}) };
}

function ambientFunctionSignatureInfo(
  ownerStatement: Statement,
  fn: FunctionStatement
): SignatureInformation {
  const parameters = fn.parameters
    .filter((parameter) => parameter.thisParameter !== true)
    .map((parameter) => ({
      label: formatParameterLabel({
        name: parameter.name instanceof Identifier ? parameter.name.name : "arg",
        typeName: parameter.typeAnnotation?.name ?? "unknown",
        optional: parameter.optional === true || parameter.defaultValue !== undefined,
        rest: parameter.rest === true
      })
    }));
  const documentation = readDocumentationFromNamedNode({
    firstToken: ownerStatement.firstToken ?? fn.firstToken,
    name: fn.name
  });
  return {
    label: `${fn.name.name}(${parameters.map((parameter) => parameter.label).join(", ")}): ${fn.returnType?.name ?? "unknown"}`,
    parameters,
    ...(documentation ? { documentation } : {})
  };
}

function collectAmbientFunctionOverloads(
  statements: readonly Statement[],
  memberName: string
): SignatureInformation[] {
  // Use collectAmbientFunctionStatements for the filtering logic and map each
  // matched fn back to its owner statement (the ExportStatement wrapper, if
  // any) so ambientFunctionSignatureInfo can read leading documentation comments
  // from the export wrapper's first token.
  return collectAmbientFunctionStatements(statements, memberName).map((fn) => {
    const ownerStatement = statements.find((s) => {
      const candidate = s instanceof ExportStatement
        ? (s as ExportStatement).declaration ?? s
        : s;
      return candidate === fn;
    }) ?? fn;
    return ambientFunctionSignatureInfo(ownerStatement, fn);
  });
}

function ambientDefaultImportMemberSignatures(
  program: Program,
  callee: MemberExpression,
  options: ClassResolverOptions
): SignatureInformation[] {
  if (!(callee.object instanceof Identifier) || !(callee.property instanceof Identifier)) {
    return [];
  }
  const ambientModuleDeclarations = options.ambientModuleDeclarations;
  if (!ambientModuleDeclarations) {
    return [];
  }

  const receiverName = (callee.object as Identifier).name;
  const memberName = (callee.property as Identifier).name;
  const moduleCandidates = findAmbientModuleReceiverCandidates(program, receiverName);
  if (!moduleCandidates) {
    return [];
  }

  for (const moduleName of moduleCandidates) {
    const declarations = ambientModuleDeclarations.get(moduleName);
    if (!declarations || declarations.length === 0) {
      continue;
    }

    const directSignatures = collectAmbientFunctionOverloads(declarations, memberName);
    if (directSignatures.length > 0) {
      return directSignatures;
    }

    const exportEqualsName = detectAmbientExportEqualsName(declarations);
    if (!exportEqualsName) {
      continue;
    }
    const namespaceBody = findAmbientNamespaceBody(declarations, exportEqualsName);
    if (!namespaceBody) {
      continue;
    }
    const namespaceSignatures = collectAmbientFunctionOverloads(namespaceBody, memberName);
    if (namespaceSignatures.length > 0) {
      return namespaceSignatures;
    }
  }

  return [];
}

async function nodeModuleDefaultImportMemberSignatures(
  program: Program,
  callee: MemberExpression,
  options: ClassResolverOptions
): Promise<SignatureInformation[]> {
  if (!(callee.object instanceof Identifier) || !(callee.property instanceof Identifier)) {
    return [];
  }
  const currentFilePath = options.uri ? uriToFilePath(options.uri) : null;
  if (!currentFilePath) {
    return [];
  }

  const receiverName = (callee.object as Identifier).name;
  const memberName = (callee.property as Identifier).name;
  const importStatement = program.body.find((statement) =>
    statement instanceof ImportStatement
    && (statement as ImportStatement).defaultImport?.name === receiverName
  ) as ImportStatement | undefined;
  if (!importStatement) {
    return [];
  }

  const typings = await getNodeModuleTypings(currentFilePath, importStatement.from.value, { vfs: options.vfs });
  const defaultExportName = typings?.defaultExportName;
  if (!typings || !defaultExportName) {
    return [];
  }

  const namespaceBody = findAmbientNamespaceBody(typings.declarations, defaultExportName);
  if (!namespaceBody) {
    return [];
  }
  return collectAmbientFunctionOverloads(namespaceBody, memberName);
}

function bestActiveSignature(signatures: SignatureInformation[], activeParameter: number, argumentCount: number): number {
  // Selects the best signature for display based on argument count.
  // The counterpart for definition navigation (jump-to-declaration) is
  // `findAmbientImportedOverloadRange` in `crossFileNavigation.ts`, which
  // uses the analysis-resolved overload index instead of argument count.
  if (argumentCount === 0) {
    const zeroParamIdx = signatures.findIndex((s) => (s.parameters?.length ?? 0) === 0);
    if (zeroParamIdx >= 0) return zeroParamIdx;
  }
  for (let i = 0; i < signatures.length; i++) {
    const paramCount = signatures[i]!.parameters?.length ?? 0;
    if (paramCount >= activeParameter + 1) return i;
  }
  return signatures.length - 1;
}

function signatureParameterIsVariadic(parameter: { label: string | [number, number] } | undefined): boolean {
  if (!parameter) {
    return false;
  }
  if (typeof parameter.label !== "string") {
    return false;
  }
  return parameter.label.trimStart().startsWith("...");
}

function activeParameterForSignature(signature: SignatureInformation | undefined, requestedActiveParameter: number): number {
  const parameterCount = signature?.parameters?.length ?? 0;
  if (parameterCount === 0) {
    return 0;
  }
  if (requestedActiveParameter < parameterCount) {
    return requestedActiveParameter;
  }
  const lastParameter = signature?.parameters?.[parameterCount - 1];
  if (signatureParameterIsVariadic(lastParameter)) {
    return parameterCount - 1;
  }
  return parameterCount - 1;
}

function parseDisplayFunctionSignatureText(
  name: string,
  signatureText: string,
  documentation?: string
): SignatureInformation | null {
  const trimmed = signatureText.trim();
  const parameterStart = findTopLevelTypeCharacter(trimmed, "(");
  if (parameterStart < 0) {
    return null;
  }
  const parameterEnd = findMatchingTypeDelimiter(trimmed, parameterStart, "(", ")");
  if (parameterEnd < 0) {
    return null;
  }
  const arrowIndex = trimmed.indexOf("=>", parameterEnd);
  if (arrowIndex < 0) {
    return null;
  }

  const parameterText = trimmed.slice(parameterStart + 1, parameterEnd).trim();
  const returnTypeName = trimmed.slice(arrowIndex + 2).trim();
  const parameterLabels = parameterText.length === 0 ? [] : splitTopLevelDelimitedTypeText(parameterText, new Set([","]));
  const receiverTypeName = parseFunctionTypeAnnotation(trimmed)?.receiverTypeName;
  if (receiverTypeName) {
    parameterLabels.unshift(`this: ${receiverTypeName}`);
  }
  const parameters = parameterLabels.map((label) => ({ label }));
  const label = `${name}(${parameterLabels.join(", ")}): ${returnTypeName}`;
  return { label, parameters, ...(documentation ? { documentation } : {}) };
}

function signatureInfosFromDisplayFunctionType(
  name: string,
  displayType: string | undefined,
  documentation?: string
): SignatureInformation[] {
  if (!displayType) {
    return [];
  }
  return splitTopLevelTypeText(displayType, "|")
    .map((part) => parseDisplayFunctionSignatureText(name, part, documentation))
    .filter((signature): signature is SignatureInformation => signature !== null);
}

function resolveCalleeTarget(
  analysis: Analysis,
  program: Program,
  callee: Expr
): Extract<CursorTarget, { kind: "analysis" }> | null {
  if (!callee.firstToken) {
    return null;
  }
  const target = resolveCursorTarget(
    analysis,
    callee.firstToken.range.start.line,
    callee.firstToken.range.start.column,
    program
  );
  return target && "symbolAt" in target ? target : null;
}

async function buildSignaturesFromSymbol(
  context: InvocationContext,
  analysis: Analysis,
  program: Program,
  options: ClassResolverOptions
): Promise<SignatureInformation[]> {
  if (context.isNewExpression || context.isBaseConstructor) {
    const constructorSignature = await resolveConstructorSignature(context.callee, analysis, program, options);
    if (constructorSignature) {
      const parameters = constructorSignature.parameters.map((p) => ({ label: formatParameterLabel(p) }));
      const invocation = `${constructorSignature.className}(${parameters.map((p) => p.label).join(", ")})`;
      const label = context.isBaseConstructor
        ? `${invocation}: ${constructorSignature.className}`
        : `new ${invocation}`;
      return [{ label, parameters }];
    }
  }

  // Resolve the callee through the shared cursor-target pipeline so all
  // features use the same symbol identity instead of private analysis calls.
  const target = resolveCalleeTarget(analysis, program, context.callee);
  const symbolMatch = target?.symbolAt;

  // Structured method parameters retain optional and rest markers that
  // are absent from the display text of implicit receiver symbols.
  if (context.callee instanceof Identifier && symbolMatch?.symbol.implicitReceiver) {
    const signatures = signatureInfosFromAnalysisType(symbolMatch.symbol.name, symbolMatch.symbol.type);
    if (signatures.length > 0) return signatures;
  }
  if (context.callee instanceof MemberExpression) {
    const member = context.callee;
    if (!member.computed && member.property instanceof Identifier && analysis.getImplicitReceiverExtensionIdentifiers().get(member.property)) {
      const signatures = signatureInfosFromAnalysisType(member.property.name, analysis.getExpressionType(member));
      if (signatures.length > 0) return signatures;
    }
  }

  // For identifier callees, prefer the display type string when available:
  // it preserves the original type alias names from ambient declarations
  // (e.g. `PathLike | FileHandle` rather than the expanded `string | Buffer | URL`).
  // When no display string is available, fall through to structured resolution.
  if (context.callee instanceof Identifier && symbolMatch?.symbol.valueType) {
    const documentation =
      symbolMatch.symbol.node instanceof Identifier
        ? readDocumentationForSymbol(program, symbolMatch.symbol.node as Identifier, {
            ambientModuleDeclarations: options.ambientModuleDeclarations
          })
        : undefined;
    const displaySignatures = signatureInfosFromDisplayFunctionType(
      symbolMatch.symbol.name,
      symbolMatch.symbol.valueType,
      documentation
    );
    if (displaySignatures.length > 0) {
      return displaySignatures;
    }
  }

  if (context.callee instanceof MemberExpression) {
    const nodeModuleSignatures = await nodeModuleDefaultImportMemberSignatures(
      program,
      context.callee as MemberExpression,
      options
    );
    if (nodeModuleSignatures.length > 0) {
      return nodeModuleSignatures;
    }
  }

  // Structured resolution: class/interface members, imported function types.
  const callables = await resolveCallableSignatures(context.callee, analysis, program, options);
  if (callables.length > 0) {
    return callables.map(signatureInfoFromResolved);
  }

  // Ambient default-import member signatures (e.g. `util.format`).
  if (context.callee instanceof MemberExpression) {
    const ambientSignatures = ambientDefaultImportMemberSignatures(
      program,
      context.callee as MemberExpression,
      options
    );
    if (ambientSignatures.length > 0) {
      return ambientSignatures;
    }
  }

  if (!symbolMatch) {
    if (context.callee instanceof MemberExpression) {
      const member = context.callee as MemberExpression;
      if (!member.computed && member.property instanceof Identifier) {
        const memberName = (member.property as Identifier).name;
        const memberType = analysis.getExpressionTypes().get(context.callee);
        const signatures = signatureInfosFromAnalysisType(memberName, memberType);
        if (signatures.length > 0) {
          return signatures;
        }
      }
    }
    const constructorSignature = await resolveConstructorSignature(context.callee, analysis, program, options);
    if (!constructorSignature) {
      return [];
    }
    const parameters = constructorSignature.parameters.map((p) => ({ label: formatParameterLabel(p) }));
    const label = `new ${constructorSignature.className}(${parameters.map((p) => p.label).join(", ")})`;
    return [{ label, parameters }];
  }

  const documentation =
    symbolMatch.symbol.node instanceof Identifier
      ? readDocumentationForSymbol(program, symbolMatch.symbol.node as Identifier, {
          ambientModuleDeclarations: options.ambientModuleDeclarations
        })
      : undefined;

  // Structured type resolution via the analysis type system.
  const functionType = toFunctionType(symbolMatch.symbol.type);
  if (functionType) {
    return signatureInfosFromAnalysisType(symbolMatch.symbol.name, functionType, documentation);
  }

  // Display-string fallback: used when the analysis only has a display type
  // string (e.g. for imported function variables typed as `(a: T) => R` with
  // no structured AnalysisType registered).
  const displaySignatures = signatureInfosFromDisplayFunctionType(
    symbolMatch.symbol.name,
    symbolMatch.symbol.valueType,
    documentation
  );
  if (displaySignatures.length > 0) {
    return displaySignatures;
  }

  if (context.callee instanceof MemberExpression) {
    const member = context.callee as MemberExpression;
    if (!member.computed && member.property instanceof Identifier) {
      const memberName = (member.property as Identifier).name;
      const memberType = analysis.getExpressionTypes().get(context.callee);
      const signatures = signatureInfosFromAnalysisType(memberName, memberType);
      if (signatures.length > 0) {
        return signatures;
      }
    }
  }

  const constructorSignature = await resolveConstructorSignature(context.callee, analysis, program, options);
  if (!constructorSignature) {
    return [];
  }
  const parameters = constructorSignature.parameters.map((p) => ({ label: formatParameterLabel(p) }));
  const label = `new ${constructorSignature.className}(${parameters.map((p) => p.label).join(", ")})`;
  return [{ label, parameters }];
}

function findAnnotationDeclaration(program: Program, name: string): AnnotationStatement | null {
  for (const statement of declarationIndexForStatements(program.body).annotations) {
    if (statement.name.name === name) {
      return statement;
    }
  }
  for (const statement of declarationIndexForStatements(getVexaScriptRuntimeProgram().body).annotations) {
    if (statement.name.name === name) {
      return statement;
    }
  }
  for (const statement of declarationIndexForStatements(getEcmaScriptRuntimeProgram().body).annotations) {
    if (statement.name.name === name) {
      return statement;
    }
  }
  return null;
}

function annotationParameterLabel(parameter: AnnotationStatement["parameters"][number]): string {
  const name = bindingNameText(parameter.name);
  const prefix = parameter.accessModifier === "public" && parameter.isReadonly === true
    ? "const "
    : parameter.accessModifier === "public"
      ? "var "
      : "";
  return `${prefix}${name}: ${parameter.typeAnnotation?.name ?? "unknown"}`;
}

function buildAnnotationSignature(
  program: Program,
  context: AnnotationInvocationContext
): SignatureInformation | null {
  const declaration = findAnnotationDeclaration(program, context.annotation.name.name);
  if (!declaration) {
    return null;
  }
  const parameters = declaration.parameters.map((parameter) => ({
    label: annotationParameterLabel(parameter)
  }));
  return {
    label: `${declaration.name.name}(${parameters.map((parameter) => parameter.label).join(", ")})`,
    parameters
  };
}

export async function createSignatureHelp(
  program: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: ClassResolverOptions = {}
): Promise<SignatureHelp | null> {
  const annotationContext = findAnnotationInvocationContext(program, line, character);
  if (annotationContext) {
    const signature = buildAnnotationSignature(program, annotationContext);
    if (!signature) {
      return null;
    }
    return {
      signatures: [signature],
      activeSignature: 0,
      activeParameter: annotationContext.activeParameter
    };
  }
  const context = findInvocationContext(program, line, character);
  if (!context) {
    return null;
  }

  const candidates = await buildSignaturesFromSymbol(context, analysis, program, options);
  // Several union alternatives can inherit the same method.
  const labels = new Set<string>();
  const signatures = candidates.filter(({ label }) => {
    if (labels.has(label)) return false;
    labels.add(label);
    return true;
  });
  if (signatures.length === 0) {
    return null;
  }

  const start = context.callee.firstToken?.range.start;
  const selected = signatures.length > 1 && start && context.callee instanceof Identifier
    && analysis.getSymbolAt(start.line, start.column)?.symbol.implicitReceiver
    ? analysis.getSelectedCallResolutionAt(start.line, start.column)
    : null;
  const selectedLabel = selected && candidates[selected.overloadIndex]?.label;
  const activeSignature = selectedLabel
    ? signatures.findIndex(({ label }) => label === selectedLabel)
    : bestActiveSignature(signatures, context.activeParameter, context.arguments.length);

  return {
    signatures,
    activeSignature,
    activeParameter: activeParameterForSignature(signatures[activeSignature], context.activeParameter)
  };
}
