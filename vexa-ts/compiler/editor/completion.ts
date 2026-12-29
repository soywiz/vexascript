/**
 * Completion orchestrator: createCompletionItemsForPosition tries each
 * completion strategy in priority order — annotation completion, member
 * access (memberCompletion.ts), JSX block snippets, literal-receiver extension members, named
 * call arguments (argumentCompletion.ts), ranked in-scope symbols,
 * auto-imports (importCompletion.ts), and the keyword fallback — over the
 * shared contracts in completionModel.ts.
 */
import type { CompletionItem } from "vscode-languageserver/node.js";
import { type Program } from "compiler/syntax/ast";
import { Analysis } from "compiler/analysis/Analysis";
import type { AutoImportSuggestion } from "./importFixes";
import { buildAutoImportCompletionItems, identifierPrefixAtPosition, resolveAutoImportSuggestions } from "./importCompletion";
import { buildNamedArgumentCompletionItems, inferExpectedTypeForPosition } from "./argumentCompletion";
import { KEYWORD_COMPLETIONS, withCallSnippet } from "./completionModel";
import type { CompletionRequestOptions } from "./completionModel";
import { createAnalysisSession, editorParserOptions, type AnalysisSession } from "./analysisSession";
import { buildExtensionMemberCompletionItems, buildMemberAccessCompletions } from "./memberCompletion";
import { applyMemberEdits } from "./memberCompletionItemBuilders";
import { parseMemberAccessTarget } from "./memberCompletionParsing";
import { inferLiteralTypeName } from "./memberCompletionTypeNames";
import { buildContextualObjectLiteralCompletionItems, buildContextualObjectLiteralValueCompletionItems } from "./objectLiteralCompletion";
import { buildVisibleSymbolCompletionItems } from "./symbolCompletion";
import { annotationCompletionItems, annotationPrefixAtPosition } from "./annotationCompletion";
import { jsxBlockCompletionItemsAtPosition, shouldSuppressExistingSymbolCompletions } from "./completionContext";
import { cursorIsInsideQuotedLiteral, buildAssignmentLiteralCompletionItems, buildComparisonLiteralCompletionItems } from "./literalCompletion";
import { jsxTagPrefixAtPosition, recoverSourceForJsxTagCompletion, buildJsxTagCompletionItems } from "./jsxOpening";
import { jsxClosingTagPrefixAtPosition, buildJsxClosingTagCompletionItems } from "./jsxCompletion";
import { followsCommaAtPosition, jsxAttributeCompletionContextAtPosition, buildJsxAttributeCompletionItems } from "./jsxAttributes";

export function completionSessionOptions(session: AnalysisSession, uri: string) {
  return {
    ambientModuleDeclarations: session.ambientModuleDeclarations,
    externalDeclarations: session.externalDeclarations,
    externalDeclarationLocations: session.externalDeclarationLocations,
    recoverAnalysisSession: (source: string) => createAnalysisSession(source, {
      ...session,
      parserOptions: editorParserOptions(uri)
    })
  };
}

export async function createCompletionItemsForPosition(
  ast: Program | null,
  line: number,
  character: number,
  analysis?: Analysis | null,
  autoImportSuggestions: AutoImportSuggestion[] = [],
  options: CompletionRequestOptions = {}
): Promise<CompletionItem[]> {
  const jsxAttributeContext = jsxAttributeCompletionContextAtPosition(options.text, line, character);
  const continuesCommaCompletion = options.triggerCharacter === " "
    && followsCommaAtPosition(options.text, line, character);
  if (options.triggerCharacter === " " && !jsxAttributeContext && !continuesCommaCompletion) {
    return [];
  }
  const jsxBlockItems = jsxBlockCompletionItemsAtPosition(options.text, line, character);
  if (jsxBlockItems !== null) {
    return jsxBlockItems;
  }
  const jsxClosingTagPrefix = jsxClosingTagPrefixAtPosition(options.text, line, character);
  if (jsxClosingTagPrefix !== null && options.text) {
    return buildJsxClosingTagCompletionItems(options.text, line, character, jsxClosingTagPrefix);
  }
  if (!ast) {
    const jsxTagPrefix = jsxTagPrefixAtPosition(options.text, line, character);
    if (jsxTagPrefix !== null && options.text && options.recoverAnalysisSession) {
      const recoveredSource = recoverSourceForJsxTagCompletion(options.text);
      if (recoveredSource) {
        const recovered = await options.recoverAnalysisSession(recoveredSource);
        if (recovered.analysis) {
          return buildJsxTagCompletionItems(recovered.analysis, line, character, jsxTagPrefix);
        }
      }
    }
    return createKeywordOnlyCompletionItems();
  }
  const resolvedAnalysis = analysis ?? new Analysis(ast);
  const annotationPrefix = annotationPrefixAtPosition(options.text, line, character);
  if (annotationPrefix !== null) {
    return annotationCompletionItems(ast, annotationPrefix, resolvedAnalysis.getVisibleSymbolsAt(line, character));
  }
  const jsxTagPrefix = jsxTagPrefixAtPosition(options.text, line, character);
  if (jsxTagPrefix !== null) {
    return buildJsxTagCompletionItems(resolvedAnalysis, line, character, jsxTagPrefix);
  }
  if (jsxAttributeContext) {
    const jsxAttributeItems = buildJsxAttributeCompletionItems(
      resolvedAnalysis,
      line,
      character,
      jsxAttributeContext
    );
    if (jsxAttributeItems !== null) {
      return jsxAttributeItems;
    }
  }
  const memberCompletions = await buildMemberAccessCompletions(
    ast,
    resolvedAnalysis,
    line,
    character,
    options
  );
  if (memberCompletions !== null && memberCompletions.length > 0) {
    const items = memberCompletions.map(withCallSnippet);
    applyMemberEdits(items, options.text, line, character);
    options.onMemberItems?.(items);
    return items;
  }
  const memberTarget = parseMemberAccessTarget(options.text, line, character);
  const literalReceiverType = memberTarget ? inferLiteralTypeName(memberTarget.objectPath) : null;
  if (memberTarget && literalReceiverType) {
    const literalExtensionCompletions = await buildExtensionMemberCompletionItems(
      ast,
      literalReceiverType,
      memberTarget.prefix,
      options,
      resolvedAnalysis
    );
    if (literalExtensionCompletions.length > 0) {
      return literalExtensionCompletions.map(withCallSnippet);
    }
  }
  if (memberCompletions !== null) {
    return [];
  }
  const objectLiteralCompletions = await buildContextualObjectLiteralCompletionItems(
    ast,
    resolvedAnalysis,
    line,
    character,
    options
  );
  if (objectLiteralCompletions !== null) {
    return objectLiteralCompletions;
  }

  const objectLiteralValueCompletions = await buildContextualObjectLiteralValueCompletionItems(
    ast,
    resolvedAnalysis,
    line,
    character,
    options
  );
  if (objectLiteralValueCompletions !== null) {
    return objectLiteralValueCompletions;
  }

  if (options.triggerCharacter === "," || continuesCommaCompletion) {
    return [];
  }

  const expectedTypeName = await inferExpectedTypeForPosition(
    ast,
    resolvedAnalysis,
    line,
    character,
    options
  );

  const items: CompletionItem[] = [];
  const seenLabels = new Set<string>();
  for (const item of buildAssignmentLiteralCompletionItems(
    ast,
    resolvedAnalysis,
    line,
    character,
    options.text
  )) {
    seenLabels.add(item.label);
    items.push(item);
  }
  for (const item of buildComparisonLiteralCompletionItems(
    ast,
    resolvedAnalysis,
    line,
    character,
    options.text
  )) {
    if (seenLabels.has(item.label)) continue;
    seenLabels.add(item.label);
    items.push(item);
  }
  if (items.length > 0 && cursorIsInsideQuotedLiteral(options.text, line, character)) {
    return items;
  }
  const suppressExistingSymbolCompletions = shouldSuppressExistingSymbolCompletions(
    ast,
    line,
    character,
    options.text
  );

  // Named-argument suggestions (`url:`) are offered alongside the in-scope
  // symbols whenever the cursor is inside a call's argument list, ranked above
  // ordinary symbols so they surface first.
  const namedArgumentItems = await buildNamedArgumentCompletionItems(
    ast,
    resolvedAnalysis,
    line,
    character,
    options
  );
  for (const item of namedArgumentItems) {
    if (seenLabels.has(item.label)) {
      continue;
    }
    seenLabels.add(item.label);
    items.push(item);
  }

  if (!suppressExistingSymbolCompletions) {
    items.push(
      ...buildVisibleSymbolCompletionItems({
        ast,
        analysis: resolvedAnalysis,
        line,
        character,
        typedPrefix: identifierPrefixAtPosition(options.text, line, character),
        expectedTypeName,
        options,
        seenLabels
      })
    );
  }

  if (!suppressExistingSymbolCompletions) {
    const resolvedAutoImportSuggestions = await resolveAutoImportSuggestions({
      ast,
      analysis: resolvedAnalysis,
      line,
      character,
      provided: autoImportSuggestions,
      options
    });
    items.push(...buildAutoImportCompletionItems(ast, resolvedAutoImportSuggestions, seenLabels));
  }

  for (let index = 0; index < KEYWORD_COMPLETIONS.length; index += 1) {
    const item = KEYWORD_COMPLETIONS[index]!;
    if (seenLabels.has(item.label)) {
      continue;
    }
    seenLabels.add(item.label);
    items.push({
      ...item,
      sortText: `9-${String(index).padStart(4, "0")}-${item.label}`
    });
  }

  return items.map(withCallSnippet);
}

export function createKeywordOnlyCompletionItems(): CompletionItem[] {
  return [...KEYWORD_COMPLETIONS];
}
