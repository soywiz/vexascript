import type { CompletionItem, Position } from "vscode-languageserver/node.js";
import { NamedType, typeToString } from "compiler/analysis/types";
import { InterfaceStatement } from "compiler/syntax/ast";
import type { AnalysisSession } from "./analysisSession";
import { createClassResolverCache } from "./classResolver";
import { classResolverOptionsFromCompletionOptions, type CompletionRequestOptions, withCallSnippet } from "./completionModel";
import { findImportBindingByLocalName } from "./crossFileContext";
import type { ImportProgress } from "./importedDeclarations";
import { buildMemberCompletionItemsForType } from "./memberCompletion";
import { parseMemberAccessTarget } from "./memberCompletionParsing";

// Let a direct immutable import answer a member query as soon as its module
// is ready. Diagnostics and all other features still await the full session.
export function completePendingImport(
  pending: { baseSession: AnalysisSession; progress: ImportProgress; promise: Promise<AnalysisSession> },
  position: Position,
  options: CompletionRequestOptions
): Promise<CompletionItem[] | undefined> | undefined {
  const { ast, analysis } = pending.baseSession;
  if (!ast || !analysis || pending.progress.member) return;
  const { line, character } = position;
  const target = parseMemberAccessTarget(options.text, line, character);
  if (!target || target.objectPath.includes(".")) return;
  const binding = findImportBindingByLocalName(ast.body, target.objectPath);
  if (binding?.kind !== "named") return;
  const symbol = analysis.getSymbolAt(line, target.objectStartCharacter)?.symbol;
  if (symbol?.node !== binding.localNode) return;

  return new Promise(resolve => {
    void pending.promise.then(() => resolve(undefined), () => resolve(undefined));
    pending.progress.member = {
      localName: binding.localName,
      async ready(type, externalDeclarations, externalDeclarationLocations): Promise<void> {
        try {
          if (!(type instanceof NamedType) || !externalDeclarations.some(statement =>
            statement instanceof InterfaceStatement && statement.name.name === type.name)) return;
          const context = { ...options, externalDeclarations, externalDeclarationLocations };
          const items = await buildMemberCompletionItemsForType(
            ast, analysis, typeToString(type), target.prefix, line, target.memberAccessStartCharacter,
            character, context, classResolverOptionsFromCompletionOptions(context), createClassResolverCache()
          );
          if (items.length) {
            resolve(items.map(withCallSnippet));
            // Give the transport a turn before resuming synchronous checks.
            await new Promise<void>(done => globalThis.setTimeout(done, 0));
          }
        } catch {
          // A speculative lookup must never interrupt the full analysis.
          resolve(undefined);
        }
      }
    };
  });
}
