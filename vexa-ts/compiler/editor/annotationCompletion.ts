import type { Program } from "compiler/syntax/ast";
import { decoratorContextTarget, FunctionType, NamedType, type AnalysisType } from "compiler/analysis/types";
import type { AnalysisSymbol } from "compiler/analysis/model";
import { declarationIndexForStatements } from "compiler/analysis/declarationIndex";
import { getEcmaScriptRuntimeProgram, getVexaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";
import type { CompletionItem } from "vscode-languageserver/node.js";
import { CompletionCommand, CompletionItemInsertTextFormat, CompletionItemKind } from "./completionModel";

function collectAvailableAnnotations(program: Program) {
  const byName = new Map<string, import("compiler/syntax/ast").AnnotationStatement>();
  for (const statement of declarationIndexForStatements(getVexaScriptRuntimeProgram().body).annotations) {
    byName.set(statement.name.name, statement);
  }
  for (const statement of declarationIndexForStatements(getEcmaScriptRuntimeProgram().body).annotations) {
    byName.set(statement.name.name, statement);
  }
  for (const statement of declarationIndexForStatements(program.body).annotations) {
    byName.set(statement.name.name, statement);
  }
  return [...byName.values()].sort((left, right) => left.name.name.localeCompare(right.name.name));
}

export function annotationPrefixAtPosition(
  text: string | undefined,
  line: number,
  character: number
): string | null {
  if (!text) {
    return null;
  }
  const lineText = text.split("\n")[line] ?? "";
  const uptoCursor = lineText.slice(0, Math.max(0, Math.min(character, lineText.length)));
  const match = /@([A-Za-z_][A-Za-z0-9_]*)?$/u.exec(uptoCursor);
  return match ? match[1] ?? "" : null;
}

function decoratorValue(type: AnalysisType | undefined): boolean {
  if (type instanceof NamedType) return /^(Class|Method|Property|Parameter)Decorator$/.test(type.name);
  if (!(type instanceof FunctionType)) return false;
  const first = type.parameters[0]?.type;
  const second = type.parameters[1]?.type;
  if (second instanceof NamedType && decoratorContextTarget(second.name)) return true;
  return first instanceof NamedType && first.name === "Function" && type.parameters.length === 1;
}

export function annotationCompletionItems(program: Program, prefix: string, symbols: AnalysisSymbol[] = []): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, detail: string, call: boolean) => {
    seen.add(label);
    items.push({
      label,
      kind: CompletionItemKind.Function,
      detail,
      insertText: call ? `${label}($1)` : label,
      ...(call ? {
        insertTextFormat: CompletionItemInsertTextFormat.Snippet,
        command: { title: "Trigger parameter hints", command: CompletionCommand.TriggerParameterHints }
      } : {}),
      sortText: `${detail === "Annotation" ? 0 : 1}-${label}`
    });
  };
  for (const annotation of collectAvailableAnnotations(program)) {
    const label = annotation.name.name;
    if (label.startsWith(prefix)) add(label, "Annotation", annotation.parameters.length > 0);
  }
  for (const symbol of symbols) {
    if (!symbol.name.startsWith(prefix) || seen.has(symbol.name) || symbol.implicitReceiver) continue;
    if (decoratorValue(symbol.type)) add(symbol.name, "Decorator", false);
    else if (symbol.type instanceof FunctionType && decoratorValue(symbol.type.returnType)) {
      add(symbol.name, "Decorator factory", true);
    }
  }
  return items.sort((a, b) => a.label.localeCompare(b.label));
}
