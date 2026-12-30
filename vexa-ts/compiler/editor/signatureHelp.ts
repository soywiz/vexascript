import { ExportStatement, Identifier, ImportStatement, MemberExpression } from "compiler/syntax/ast";
import type { Expr, FunctionStatement, Program, Statement } from "compiler/syntax/ast";
import type { Analysis } from "compiler/analysis/Analysis";
import { type AnalysisType, declaredParameterType, FunctionType, typeToString, UnionType } from "compiler/analysis/types";

import { findMatchingTypeDelimiter, findTopLevelTypeCharacter, parseFunctionTypeAnnotation, splitTopLevelDelimitedTypeText, splitTopLevelTypeText } from "compiler/analysis/typeNames";
import type { SignatureHelp, SignatureInformation } from "vscode-languageserver/node.js";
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
import { resolveCursorTarget, type CursorTarget } from "./navigation";
import { collectAmbientFunctionStatements, findAmbientModuleReceiverCandidates } from "./crossFileContext";
import { detectAmbientExportEqualsName, findAmbientNamespaceBody } from "compiler/modulegraph/ambientTypes";
import { annotationDeclaration, annotationParameterLabels } from "./annotationNavigation";
import { argumentParameterIndex, findInvocationContext, type InvocationContext } from "./invocationContext";

export function hasSignatureHelpContext(program: Program, line: number, character: number): boolean {
  return findInvocationContext(program, line, character) !== null;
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

function activeParameterForSignature(signature: SignatureInformation, context: InvocationContext): number {
  const names = (signature.parameters ?? []).map(({ label }) =>
    typeof label === "string" ? label.split(":", 1)[0]!.replace(/^(?:\.\.\.|const |var )/u, "").replace(/\?$/u, "") : ""
  );
  return Math.min(argumentParameterIndex(context, names), Math.max(0, names.length - 1));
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
  if (context.kind === "new" || context.kind === "base") {
    const constructorSignature = await resolveConstructorSignature(context.callee, analysis, program, options);
    if (constructorSignature) {
      const parameters = constructorSignature.parameters.map((p) => ({ label: formatParameterLabel(p) }));
      const invocation = `${constructorSignature.className}(${parameters.map((p) => p.label).join(", ")})`;
      const label = context.kind === "base"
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

function buildAnnotationSignature(program: Program, name: string): SignatureInformation[] {
  const declaration = annotationDeclaration(program, name);
  if (!declaration) return [];
  const labels = annotationParameterLabels(declaration);
  return [{ label: `${name}(${labels.join(", ")})`, parameters: labels.map(label => ({ label })) }];
}

export async function createSignatureHelp(
  program: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: ClassResolverOptions = {}
): Promise<SignatureHelp | null> {
  const context = findInvocationContext(program, line, character);
  if (!context) return null;
  const candidates = context.kind === "annotation" && context.callee instanceof Identifier
    ? buildAnnotationSignature(program, context.callee.name)
    : await buildSignaturesFromSymbol(context, analysis, program, options);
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
    activeParameter: activeParameterForSignature(signatures[activeSignature]!, context)
  };
}
