import type { Expr, Program } from "compiler/syntax/ast";
/**
 * Call-argument completion strategy: argument-position detection, named
 * argument (`name:`) suggestions, and expected-type inference used to rank
 * in-scope symbols. Orchestrated by createCompletionItemsForPosition in
 * completion.ts.
 */
import { resolveCallableSignature, resolveConstructorSignature } from "./classResolver";
import { CompletionItemKind, classResolverOptionsFromCompletionOptions } from "./completionModel";
import type { CompletionRequestOptions } from "./completionModel";
import { containsPosition, nodeRange, type Position } from "./ranges";
import type { Analysis } from "compiler/analysis/Analysis";
import type { CompletionItem } from "vscode-languageserver/node.js";
import { argumentParameterIndex, findInvocationContext, type InvocationContext } from "./invocationContext";
import type { DisplayParameterLike } from "./functionTypeDisplay";

function insideArgument(context: InvocationContext, position: Position): boolean {
  const argument = context.arguments[context.activeParameter];
  const range = argument && nodeRange(argument);
  return !!range && containsPosition(range, position);
}

export interface ArgumentCompletionContext {
  callee: Expr;
  argumentIndex: number;
  kind: "call" | "new" | "base";
}

export function findArgumentCompletionContext(
  ast: Program,
  line: number,
  character: number
): ArgumentCompletionContext | null {
  const context = findInvocationContext(ast, line, character);
  if (!context || context.kind === "annotation" || !insideArgument(context, { line, character })) return null;
  return { callee: context.callee, kind: context.kind, argumentIndex: context.activeParameter };
}

function buildNamedArgumentCompletionItems(parameters: readonly DisplayParameterLike[]): CompletionItem[] {
  const items: CompletionItem[] = [];
  for (const parameter of parameters) {
    if (parameter.rest) {
      continue;
    }
    items.push({
      label: `${parameter.name}:`,
      kind: CompletionItemKind.Field,
      detail: `Named argument: ${parameter.typeName}`,
      filterText: parameter.name,
      insertText: `${parameter.name}: `,
      sortText: `0-${parameter.name}`
    });
  }
  return items;
}

export async function argumentCompletions(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: CompletionRequestOptions
): Promise<{ items: CompletionItem[]; expectedTypeName: string | null }> {
  const context = findInvocationContext(ast, line, character);
  if (!context || context.kind === "annotation") return { items: [], expectedTypeName: null };
  const resolverOptions = classResolverOptionsFromCompletionOptions(options);
  const signature = context.kind === "call"
    ? await resolveCallableSignature(context.callee, analysis, ast, resolverOptions)
    : await resolveConstructorSignature(context.callee, analysis, ast, resolverOptions);
  const parameters = signature?.parameters ?? [];
  const index = argumentParameterIndex(context, parameters.map(parameter => parameter.name));
  const expectedTypeName = insideArgument(context, { line, character }) ? parameters[index]?.typeName ?? null : null;
  return { items: buildNamedArgumentCompletionItems(parameters), expectedTypeName };
}
