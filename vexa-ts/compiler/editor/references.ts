import { Identifier } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type { Location, PrepareRenameResult, WorkspaceEdit } from "vscode-languageserver/node.js";
import { fromSourceRange } from "./ranges";
import type { Analysis, AnalysisRange } from "compiler/analysis/Analysis";
import { documentationIdentifier, findDocumentationReferenceRangesForIdentifier } from "./documentationNavigation";
import { resolveCursorTarget, type CursorTarget } from "./navigation";

function analysisRangeKey(range: AnalysisRange): string {
  return `${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`;
}

function parameterIdentifierFromCursor(analysis: Analysis, program: Program | undefined, target: CursorTarget): Identifier | undefined {
  if (target.kind === "documentationParameter") return documentationIdentifier(target.reference);
  if (!program) return undefined;
  const symbol = analysis.getSymbolAt(target.line, target.character)?.symbol;
  return symbol?.kind === "parameter" && symbol.node instanceof Identifier ? symbol.node : undefined;
}

export function collectReferenceRanges(
  analysis: Analysis,
  line: number,
  character: number,
  includeDeclaration: boolean,
  program?: Program
): AnalysisRange[] {
  const target = resolveCursorTarget(analysis, line, character, program);
  if (!target) {
    return [];
  }
  const parameterIdentifier = parameterIdentifierFromCursor(analysis, program, target);
  if (!parameterIdentifier) {
    return analysis.getReferenceRangesAt(target.line, target.character, includeDeclaration);
  }

  const baseRanges = analysis.getReferenceRangesAt(
    parameterIdentifier.firstToken?.range.start.line ?? target.line,
    parameterIdentifier.firstToken?.range.start.column ?? target.character,
    includeDeclaration
  );
  const documentationRanges = program
    ? findDocumentationReferenceRangesForIdentifier(program, parameterIdentifier).map(fromSourceRange)
    : [];
  const merged: AnalysisRange[] = [];
  const seen = new Set<string>();
  for (const range of [...baseRanges, ...documentationRanges]) {
    const key = analysisRangeKey(range);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(range);
  }
  return merged;
}

export function createPrepareRename(
  analysis: Analysis,
  line: number,
  character: number,
  program?: Program
): PrepareRenameResult | null {
  const target = resolveCursorTarget(analysis, line, character, program);
  if (!target) {
    return null;
  }
  if (target.kind === "documentationParameter") {
    const identifier = documentationIdentifier(target.reference);
    return identifier ? { range: fromSourceRange(target.reference.referenceRange), placeholder: identifier.name } : null;
  }
  if (target.kind === "annotation" || !target.symbolAt) {
    return null;
  }

  const symbolAt = target.symbolAt;
  if (symbolAt.symbol.declaredOffset < 0) {
    return null;
  }

  return {
    range: symbolAt.range,
    placeholder: symbolAt.symbol.name
  };
}

export function createRenameWorkspaceEdit(
  analysis: Analysis,
  uri: string,
  line: number,
  character: number,
  newName: string,
  program?: Program
): WorkspaceEdit | null {
  const ranges = collectReferenceRanges(analysis, line, character, true, program);
  if (ranges.length === 0) {
    return null;
  }

  return {
    changes: {
      [uri]: ranges.map((range) => ({
        range,
        newText: newName
      }))
    }
  };
}

export function createReferences(
  analysis: Analysis,
  uri: string,
  line: number,
  character: number,
  includeDeclaration: boolean,
  program?: Program
): Location[] {
  const ranges = collectReferenceRanges(analysis, line, character, includeDeclaration, program);
  return ranges.map((range) => ({
    uri,
    range
  }));
}
