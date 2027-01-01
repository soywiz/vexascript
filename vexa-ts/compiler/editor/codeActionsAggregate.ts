import {
  type CodeAction,
  type Diagnostic,
  type Range
} from "vscode-languageserver/node.js";
import { expressionRefactors } from "./refactorExpressions";
import { CodeActionKind } from "./codeActionKinds";
import type { Program } from "compiler/syntax/ast";
import type { Analysis } from "compiler/analysis/Analysis";
import type { ProjectSessionLike } from "compiler/analysis/projectIndex";
import { findDeclarationKeywordReplacementsAtPosition } from "./keywordFixes";
import { createAutoImportCodeActions } from "./importFixes";
import { createCallFixCodeActions } from "./callFixes";
import { createFunctionShorthandCodeActions } from "./functionShorthandFixes";
import { createReturnTypeCodeActions } from "./returnTypeFixes";
import { createCreateMemberCodeActions } from "./memberFixes";
import { createStringTemplateCodeActions } from "./stringTemplateFixes";
import { createTrailingLambdaCodeActions } from "./trailingLambdaFixes";
import { createEmptyClassBodyCodeActions } from "./emptyClassBodyFixes";
import { createTypeFixCodeActions } from "./typeFixes";
import { createInterfaceImplementationCodeActions } from "./interfaceImplementationFixes";
import { createOverrideModifierCodeActions } from "./overrideModifierFixes";
import { createThisCodeActions } from "./thisFixes";
import { createNullableAccessCodeActions } from "./nullableAccessFixes";
import { createMemberKeywordCodeActions } from "./memberKeywordFixes";
import { createUnusedImportCodeActions } from "./unusedImportFixes";
import { createDuplicateClassVariableCodeActions } from "./duplicateClassVariableFixes";
import { createCharacterLiteralCodeActions } from "./characterLiteralFixes";
import { createInitializationCodeActions } from "./initializationFixes";
import { createInstallDependencyCodeActions } from "./installDependencyFixes";
import { createMatchConditionalCodeActions } from "./matchConditionalFixes";
import type { SymbolExportProvider } from "./importFixes";
import type { CanonicalSyntax } from "compiler/project/canonicalSyntax";

/**
 * Shared code-action collection used by both the LSP server and the Monaco
 * in-process providers. Centralising the list of quick-fix producers keeps the
 * editors at parity: any fix added here is offered by VS Code (via LSP) and by
 * the Monaco plugin (via the direct compiler providers) without duplication.
 *
 * The returned actions carry their `edit` inline so both the LSP and Monaco
 * clients can apply a selected quick fix immediately, without a second
 * code-action resolve round trip.
 */
export interface CollectCodeActionsParams {
  uri: string;
  text: string;
  ast: Program | null;
  analysis: Analysis | null;
  range: Range;
  diagnostics: Diagnostic[];
  sourceRoots: string[];
  importMappings?: Readonly<Record<string, string>>;
  getSessionForFilePath?: (filePath: string) => ProjectSessionLike | null | Promise<ProjectSessionLike | null>;
  getExportedSymbols?: SymbolExportProvider;
  refreshDiagnosticsCommand?: string;
  installDependenciesCommand?: string;
  canonicalSyntax?: CanonicalSyntax;
}

export async function collectCodeActions(params: CollectCodeActionsParams): Promise<CodeAction[]> {
  const { uri, text, ast, analysis, range, diagnostics, sourceRoots } = params;
  if (!ast) {
    return [];
  }

  const crossFile = params.getSessionForFilePath
    ? { getSessionForFilePath: params.getSessionForFilePath }
    : {};

  const actions = expressionRefactors(uri, text, ast, analysis, range, params.canonicalSyntax);
  const hasDiagnostics = diagnostics.length > 0;

  actions.push(...createCharacterLiteralCodeActions({ uri, text, diagnostics }));
  actions.push(...createInitializationCodeActions({ uri, text, ast, analysis, diagnostics }));
  if (params.installDependenciesCommand) {
    actions.push(...await createInstallDependencyCodeActions({
      uri,
      ast,
      diagnostics,
      commandName: params.installDependenciesCommand
    }));
  }

  const replacements = findDeclarationKeywordReplacementsAtPosition(
    ast,
    range.start.line,
    range.start.character,
    params.canonicalSyntax
  );
  for (const replacement of replacements) {
    actions.push({
      title: `Replace '${replacement.from}' with '${replacement.to}'`,
      kind: CodeActionKind.QuickFix,
      edit: {
        changes: {
          [uri]: [
            {
              range: replacement.range,
              newText: replacement.to
            }
          ]
        }
      }
    });
  }

  actions.push(
    ...createFunctionShorthandCodeActions({
      uri,
      ast,
      text,
      position: range.start
    })
  );

  actions.push(
    ...await createReturnTypeCodeActions({
      uri,
      ast,
      analysis,
      position: range.start,
      options: { uri, sourceRoots, ...crossFile }
    })
  );

  actions.push(
    ...createStringTemplateCodeActions({
      uri,
      ast,
      text,
      position: range.start
    })
  );

  actions.push(
    ...createTrailingLambdaCodeActions({
      uri,
      ast,
      text,
      position: range.start
    })
  );

  actions.push(
    ...createEmptyClassBodyCodeActions({
      uri,
      ast,
      text,
      position: range.start
    })
  );

  actions.push(
    ...createMatchConditionalCodeActions({
      uri,
      ast,
      text,
      position: range.start
    })
  );

  actions.push(
    ...createMemberKeywordCodeActions({
      uri,
      ast,
      position: range.start,
      ...(params.canonicalSyntax ? { canonicalSyntax: params.canonicalSyntax } : {})
    })
  );

  actions.push(
    ...createThisCodeActions({
      uri,
      ast,
      analysis,
      position: range.start
    })
  );

  actions.push(
    ...createNullableAccessCodeActions({
      uri,
      ast,
      diagnostics
    })
  );

  actions.push(
    ...createUnusedImportCodeActions({
      uri,
      ast,
      text,
      diagnostics
    })
  );

  // Intentionally disabled for now, but keep the implementation in
  // assignVariableFixes.ts so it can be re-enabled without rebuilding it.

  if (hasDiagnostics) {
    actions.push(
      ...await createAutoImportCodeActions({
        uri,
        ast,
        diagnostics,
        sourceRoots,
        ...(params.importMappings ? { importMappings: params.importMappings } : {}),
        ...(params.getExportedSymbols ? { getExportedSymbols: params.getExportedSymbols } : {})
      })
    );

    actions.push(
      ...createCallFixCodeActions({
        uri,
        text,
        ast,
        analysis,
        diagnostics
      })
    );

    actions.push(
      ...createDuplicateClassVariableCodeActions({
        uri,
        ast,
        text,
        range,
        diagnostics
      })
    );

    actions.push(
      ...await createCreateMemberCodeActions({
        ...(params.canonicalSyntax ? { canonicalSyntax: params.canonicalSyntax } : {}),
        uri,
        ast,
        analysis,
        diagnostics,
        sourceRoots,
        ...crossFile
      })
    );

    actions.push(
      ...await createTypeFixCodeActions({
        uri,
        text,
        ast,
        analysis,
        diagnostics,
        sourceRoots,
        ...crossFile,
        ...(params.refreshDiagnosticsCommand
          ? { commandName: params.refreshDiagnosticsCommand }
          : {})
      })
    );

    actions.push(
      ...await createInterfaceImplementationCodeActions({
        uri,
        ast,
        diagnostics,
        sourceRoots,
        ...(params.canonicalSyntax ? { canonicalSyntax: params.canonicalSyntax } : {}),
        ...crossFile
      })
    );

    actions.push(...createOverrideModifierCodeActions({ uri, ast, diagnostics }));
  }

  return actions;
}
