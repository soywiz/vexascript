import { Identifier, VarStatement } from "compiler/syntax/ast";
import { parseSource } from "compiler/parse";
import { isDomRuntimeNode } from "compiler/runtime/domDeclarations";
import { isEcmaScriptRuntimeNode, isVexaScriptRuntimeNode } from "compiler/runtime/ecmascriptDeclarations";
import type { Location, PrepareRenameResult, TextEdit, WorkspaceEdit } from "vscode-languageserver/node.js";
import {
  aliasAtPosition,
  ambientDeclarationLocationForSymbol,
  localRenameWorkspaceEdit,
  resolveCanonicalSymbol,
  resolveReexportAt,
  VIRTUAL_DOM_DECLARATION_FILE_PATH,
  VIRTUAL_ECMA_DECLARATION_FILE_PATH,
  VIRTUAL_VEXA_DECLARATION_FILE_PATH,
  type ResolveContext
} from "./crossFileContext";
import { literalFieldAt, localFieldAt, resolveReferencesAcrossFiles } from "./crossFileReferences";
import { fieldKey, findMemberExpressionAtPosition, resolveCanonicalMemberSymbol } from "./crossFileTypeResolution";
import { nodeRange } from "./ranges";
import { createPrepareRename } from "./references";

function isVirtualRuntimeFilePath(filePath: string): boolean {
  return (
    filePath === VIRTUAL_DOM_DECLARATION_FILE_PATH ||
    filePath === VIRTUAL_ECMA_DECLARATION_FILE_PATH ||
    filePath === VIRTUAL_VEXA_DECLARATION_FILE_PATH
  );
}

export function isNonRenameableSymbol(context: ResolveContext, symbol: { filePath: string } | null): boolean {
  if (symbol && isVirtualRuntimeFilePath(symbol.filePath)) {
    return true;
  }

  if (!context.session.analysis) {
    return false;
  }

  const symbolAt = context.session.analysis.getSymbolAt(context.line, context.character);
  if (!symbolAt) {
    return false;
  }

  if (
    isEcmaScriptRuntimeNode(symbolAt.symbol.node) ||
    isVexaScriptRuntimeNode(symbolAt.symbol.node) ||
    isDomRuntimeNode(symbolAt.symbol.node)
  ) {
    return true;
  }

  if (context.session.ast) {
    const ambientLocation = ambientDeclarationLocationForSymbol(
      context.session,
      symbolAt.symbol.node,
      symbolAt.symbol.name
    );
    if (ambientLocation) {
      return true;
    }
  }

  return false;
}

export async function resolvePrepareRenameAcrossFiles(
  context: ResolveContext
): Promise<PrepareRenameResult | null> {
  const forwarded = await resolveReexportAt(context, true);
  if (forwarded) return { range: forwarded.range, placeholder: forwarded.target.name };
  const symbol = await resolveCanonicalSymbol(context);
  if (isNonRenameableSymbol(context, symbol)) {
    return null;
  }

  if (!context.session.analysis) {
    return null;
  }
  const alias = aliasAtPosition(context);
  if (alias?.exported) {
    const range = nodeRange(alias.binding.importedNode);
    if (range) return { range, placeholder: alias.binding.importedName };
  }
  const property = localFieldAt(context);
  if (property) return { range: property.range, placeholder: property.field.name };
  const literal = await literalFieldAt(context);
  if (literal) return { range: literal.range, placeholder: literal.symbol.memberName };
  const local = createPrepareRename(
    context.session.analysis,
    context.line,
    context.character,
    context.session.ast ?? undefined
  );
  if (local || !context.session.ast) return local;

  const member = findMemberExpressionAtPosition(context.session.ast, context.line, context.character);
  const implicit = member ? undefined : context.session.analysis.getSymbolAt(context.line, context.character);
  if (!member && !implicit?.symbol.implicitReceiverExtensionReceiver) return null;
  const owner = await resolveCanonicalMemberSymbol(context, member ?? undefined);
  if (!owner || owner.extension === "property" || !owner.filePath.endsWith(".vx")) return null;
  if (!member) return implicit ? { range: implicit.range, placeholder: owner.memberName } : null;
  const key = fieldKey(member.property, member.computed);
  return key ? { range: key.range, placeholder: key.name } : null;
}

// Contextual VexaScript keywords such as `fun` can still be legal bindings.
// A strict JavaScript module must also accept the emitted identifier.
const reservedBindingName = /^(arguments|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|eval|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/;

export async function resolveRenameAcrossFiles(
  context: ResolveContext,
  newName: string
): Promise<WorkspaceEdit | null> {
  const parsed = parseSource(`let ${newName} = 0`);
  const declaration = parsed.ast?.body[0];
  if (parsed.parserIssues.length > 0 || parsed.ast?.body.length !== 1 ||
      !(declaration instanceof VarStatement) || !(declaration.name instanceof Identifier) ||
      declaration.name.name !== newName) {
    throw new Error(`Invalid identifier ${JSON.stringify(newName)}`);
  }
  const symbol = await resolveCanonicalSymbol(context);
  if (isNonRenameableSymbol(context, symbol)) {
    return null;
  }

  const analysis = context.session.analysis;
  const target = analysis?.getSymbolAt(context.line, context.character)?.symbol;
  if (analysis && target && !target.implicitReceiver && target.name !== newName &&
      (target.kind === "variable" || target.kind === "parameter" || target.kind === "function")) {
    if (reservedBindingName.test(newName)) throw new Error(`Invalid identifier ${JSON.stringify(newName)}`);
    if (analysis.hasRenameConflict(target, newName)) {
      throw new Error(`Identifier ${JSON.stringify(newName)} is already in scope`);
    }
  }
  const locations = await resolveReferencesAcrossFiles(context, true, true);
  return workspaceRenameEdit(locations, newName) ?? localRenameWorkspaceEdit(context, newName);
}

function workspaceRenameEdit(locations: Location[], newName: string): WorkspaceEdit | null {
  if (!locations.length) return null;
  const changes: Record<string, TextEdit[]> = {};
  for (const { uri, range } of locations) {
    (changes[uri] ??= []).push({ range, newText: newName });
  }
  return { changes };
}
