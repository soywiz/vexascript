import type { Analysis } from "compiler/analysis/Analysis";
import type { Program } from "compiler/syntax/ast";
import type { ClassResolverCache, ClassResolverOptions } from "./classResolver";
import type { CompletionRequestOptions } from "./completionModel";
import { findMemberAccessDot } from "./memberCompletionParsing";
import {
  receiverTypeNameBeforePosition,
  receiverTypeNameEndingAt,
  receiverTypeNameFromContainingMemberAccess
} from "./memberCompletionTypeNames";
import type { CompletionItem } from "vscode-languageserver/node.js";

export interface AnalyzedReceiverCompletionResult {
  foundDot: boolean;
  hasKnownReceiverType: boolean;
  items: CompletionItem[];
}

export async function buildAnalyzedReceiverMemberAccessCompletions(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: CompletionRequestOptions,
  resolverOptions: ClassResolverOptions,
  resolverCache: ClassResolverCache,
  buildMemberCompletionItemsForType: (
    ast: Program,
    analysis: Analysis,
    className: string,
    prefix: string,
    line: number,
    dotCharacter: number,
    prefixEndCharacter: number,
    options: CompletionRequestOptions,
    resolverOptions: ClassResolverOptions,
    resolverCache: ClassResolverCache
  ) => Promise<CompletionItem[]>
): Promise<AnalyzedReceiverCompletionResult> {
  const dot = findMemberAccessDot(options.text, line, character);
  if (!dot) {
    return {
      foundDot: false,
      hasKnownReceiverType: false,
      items: []
    };
  }

  const receiverTypeName =
    receiverTypeNameFromContainingMemberAccess(analysis, line, character) ??
    (dot.receiverEndCharacter !== null
      ? receiverTypeNameEndingAt(analysis, line, dot.receiverEndCharacter)
      : receiverTypeNameBeforePosition(analysis, line, dot.dotCharacter));
  if (!receiverTypeName || receiverTypeName === "unknown") {
    return {
      foundDot: true,
      hasKnownReceiverType: false,
      items: []
    };
  }

  return {
    foundDot: true,
    hasKnownReceiverType: true,
    items: await buildMemberCompletionItemsForType(
      ast,
      analysis,
      receiverTypeName,
      dot.prefix,
      line,
      dot.dotCharacter,
      character,
      options,
      resolverOptions,
      resolverCache
    )
  };
}
