import type { IPosition, IRange } from "monaco-editor";
import type { Diagnostic, Range } from "vscode-languageserver/node.js";
import type { Statement } from "compiler/syntax/ast";
import { parseSource } from "compiler/parse";
import { createAnalysisSession } from "compiler/editor/analysisSession";
import { createAutoAwaitDecorations } from "compiler/editor/autoAwaitDecorations";
import { collectCodeActions } from "compiler/editor/codeActionsAggregate";
import { completionSessionOptions, createCompletionItemsForPosition } from "compiler/editor/completion";
import { recoverSourceForJsxTagCompletion } from "compiler/editor/jsxOpening";
import { createClassResolverCache } from "compiler/editor/classResolver";
import { collectDeprecatedSemanticTokenModifiers } from "compiler/editor/deprecatedSemanticTokens";
import { createDocumentHighlights, createFoldingRanges, createSelectionRanges } from "compiler/editor/documentFeatures";
import { createOnTypeFormattingEdits } from "compiler/editor/onTypeFormatting";
import { createFullDocumentFormatEdit, createRangeFormatEdit } from "compiler/editor/formatting";
import { collectAllImportedDeclarations } from "compiler/editor/importedDeclarations";
import { createInlayHints } from "compiler/editor/inlayHints";
import {
  resolveDefinitionWithLocalFallback,
  resolveHoverWithLocalFallback,
  resolvePrepareRenameAcrossFiles,
  resolveReferencesAcrossFiles,
  resolveRenameAcrossFiles,
} from "compiler/editor/crossFileNavigation";
import { createSignatureHelp } from "compiler/editor/signatureHelp";
import { createDocumentSymbols } from "compiler/editor/symbols";
import { createSemanticTokens } from "compiler/editor/semanticTokens";
import { setVfs } from "compiler/vfs";
import type { AmbientModuleLocation } from "compiler/editor/ambientTypesLoader";
import * as runtimeUrls from "../../generated/embed-asset-manifest";
import { createEmbeddedRuntime, isRuntimeDeclarationPath } from "./embeddedRuntime";
import { WorkspaceVfs } from "./workspaceVfs";
import {
  createCachedWorkspaceSessionResolver,
  createWorkspaceAnalysisResolver,
  createWorkspaceSymbolIndex,
  isWorkspaceGlobal,
  type VexaLanguageWorkerSnapshot,
} from "./workspaceSessions";
import { collectWorkspaceDiagnostics } from "./workspaceDiagnostics";
import {
  createFolderEntry,
  pathToUri,
  type WorkspaceEntry,
} from "./workspace";
import {
  normalizeWorkspacePath as normalizePath,
  workspacePathDirname as dirname,
} from "./workspacePaths";

type WorkerRequest = { id: number; snapshot: VexaLanguageWorkerSnapshot } & (
  | { feature: "formatDocument" | "diagnostics" | "autoAwaitDecorations" | "documentSymbols" | "foldingRanges"; params?: Record<string, never> }
  | { feature: "formatRange" | "inlayHints"; params: { range: IRange } }
  | { feature: "formatOnType"; params: { position: IPosition; character: string } }
  | { feature: "completion" | "hover" | "signatureHelp" | "definition" | "renameLocation"
      | "documentHighlights" | "linkedEditingRanges"; params: IPosition }
  | { feature: "references"; params: IPosition & { includeDeclaration: boolean } }
  | { feature: "renameEdits"; params: IPosition & { newName: string } }
  | { feature: "codeActions"; params: { range: Range; diagnostics: Diagnostic[] } }
  | { feature: "selectionRanges"; params: { positions: IPosition[] } }
  | { feature: "semanticTokens"; params?: { range?: IRange } }
);

const runtime = createEmbeddedRuntime(runtimeUrls);

function offsetToPosition(source: string, offset: number): { lineNumber: number; column: number } {
  const safeOffset = Math.max(0, Math.min(offset, source.length));
  let lineNumber = 1;
  let lineStart = 0;
  for (let index = 0; index < safeOffset; index += 1) {
    if (source.charCodeAt(index) === 10) {
      lineNumber += 1;
      lineStart = index + 1;
    }
  }
  return { lineNumber, column: safeOffset - lineStart + 1 };
}

function ensureFoldersForEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  const folderPaths = new Set<string>(["/"]);
  for (const entry of entries) {
    let current = normalizePath(entry.path);
    if (entry.kind === "file") {
      current = dirname(current);
    }
    while (current !== "/") {
      folderPaths.add(current);
      current = dirname(current);
    }
  }
  const existingPaths = new Set(entries.map((entry) => entry.path));
  return [
    ...entries,
    ...[...folderPaths]
      .filter((path) => !existingPaths.has(path))
      .map((path) => createFolderEntry(path)),
  ];
}

const collectWorkspaceSymbols = createWorkspaceSymbolIndex();
const analyzeDocument = createWorkspaceAnalysisResolver();

function createWorkerContext(snapshot: VexaLanguageWorkerSnapshot) {
  const entries = ensureFoldersForEntries([
    ...snapshot.entries.filter((entry) => !isRuntimeDeclarationPath(entry.path) && entry.path !== "/runtime"),
    ...runtime.entries(),
  ]);
  const importMappings = Object.fromEntries(
    Object.entries(snapshot.importMappings ?? {}).map(([specifier, targetPath]) => [specifier, normalizePath(targetPath)])
  );

  const getWorkspaceFileSource = (uri: string): string | null => {
    if (uri === snapshot.uri) {
      return snapshot.source;
    }
    const entry = entries.find((candidate) => candidate.kind === "file" && candidate.uri === uri);
    return entry?.kind === "file" ? entry.content : null;
  };

  const workspaceVfs = new WorkspaceVfs({
    getEntries: () => entries,
    readWorkspaceFile: (uri) => getWorkspaceFileSource(uri),
  });
  setVfs(workspaceVfs);

  const getWorkspaceGlobalDeclarations = async () => {
    const declarations: Statement[] = [];
    const locations = new Map<Statement, AmbientModuleLocation>();
    for (const entry of entries) {
      if (entry.kind !== "file" || !isWorkspaceGlobal(entry.path, snapshot)) continue;
      const source = getWorkspaceFileSource(entry.uri) ?? entry.content;
      for (const statement of parseSource(source).ast?.body ?? []) {
        declarations.push(statement);
        locations.set(statement, {
          filePath: entry.path,
          line: statement.firstToken?.range.start.line ?? 0,
          character: statement.firstToken?.range.start.column ?? 0
        });
      }
    }
    return { declarations, locations };
  };

  const getWorkspaceSessionForFilePath = createCachedWorkspaceSessionResolver({
    workspaceVfs,
    getAmbientDeclarations: async () => (await runtime.ready()).ambientDeclarations,
    getGlobalDeclarations: getWorkspaceGlobalDeclarations,
    getWorkspaceFileSource,
    getWorkspaceRevision: () => 0,
    isRuntimeDeclarationPath,
    pathToUri,
  });

  const getWorkspaceExportedSymbols = () => collectWorkspaceSymbols(entries, importMappings, snapshot);

  const resolverContext = {
    uri: snapshot.uri,
    sourceRoots: [],
    vfs: workspaceVfs,
    importMappings,
    getSessionForFilePath: getWorkspaceSessionForFilePath,
    getExportedSymbols: getWorkspaceExportedSymbols,
  };

  return { getWorkspaceGlobalDeclarations, resolverContext, workspaceVfs };
}

async function createSession(snapshot: VexaLanguageWorkerSnapshot, context: ReturnType<typeof createWorkerContext>) {
  if (isRuntimeDeclarationPath(snapshot.path)) {
    return createAnalysisSession(snapshot.source);
  }
  return analyzeDocument(snapshot, async (_document, session) => {
    const { ambientDeclarations } = await runtime.ready();
    const recoveredSource = session.ast ? null : recoverSourceForJsxTagCompletion(snapshot.source);
    const importAst = session.ast ?? (recoveredSource ? parseSource(recoveredSource).ast : null);
    const decorators = await context.workspaceVfs.decoratorOptions(snapshot.path, snapshot.source);
    if (!importAst) return { externalDeclarations: [], ambientDeclarations, ...decorators };
    const imports = await collectAllImportedDeclarations(importAst, context.resolverContext);
    const globals = await context.getWorkspaceGlobalDeclarations();
    return {
      ...decorators,
      ...imports,
      ambientDeclarations: [...globals.declarations, ...ambientDeclarations],
      ambientDeclarationLocations: globals.locations,
    };
  });
}

function toLspRange(range: IRange) {
  return {
    start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
  };
}

async function runFeature(request: WorkerRequest): Promise<unknown> {
  const { feature, params } = request;
  switch (feature) {
    case "formatDocument":
      return createFullDocumentFormatEdit(request.snapshot.source);
    case "formatRange":
      return createRangeFormatEdit(request.snapshot.source, toLspRange(params.range));
    case "formatOnType": {
      const position = params.position;
      return createOnTypeFormattingEdits(
        request.snapshot.source,
        { line: position.lineNumber - 1, character: position.column - 1 },
        params.character
      );
    }
  }

  await runtime.ready();
  const context = createWorkerContext(request.snapshot);
  const session = await createSession(request.snapshot, context);

  switch (feature) {
    case "diagnostics":
      return collectWorkspaceDiagnostics(
        {
          uri: { toString: () => request.snapshot.uri },
          getValue: () => request.snapshot.source,
          getPositionAt: (offset: number) => offsetToPosition(request.snapshot.source, offset),
        },
        session,
        context.resolverContext
      );

    case "autoAwaitDecorations":
      return !session.ast || !session.analysis ? [] : createAutoAwaitDecorations(session.ast, session.analysis);

    case "completion": {
      const completionOptions = {
        text: request.snapshot.source,
        ...context.resolverContext,
        ambientDeclarations: session.ambientDeclarations,
        ...completionSessionOptions(session, request.snapshot.uri),
        classResolverCache: createClassResolverCache(),
      };
      const items = await createCompletionItemsForPosition(
        session.ast,
        params.lineNumber - 1,
        params.column - 1,
        session.analysis,
        [],
        completionOptions
      );
      return { keywordOnly: !session.ast || !session.analysis, items };
    }

    case "hover": {
      if (!session.analysis || !session.ast) return null;
      return resolveHoverWithLocalFallback({
        line: params.lineNumber - 1,
        character: params.column - 1,
        session,
        ...context.resolverContext,
      });
    }

    case "signatureHelp":
      if (!session.ast || !session.analysis) return null;
      return createSignatureHelp(
        session.ast,
        session.analysis,
        params.lineNumber - 1,
        params.column - 1,
        {
          ...context.resolverContext,
          ambientDeclarations: session.ambientDeclarations,
          ambientModuleDeclarations: session.ambientModuleDeclarations,
          externalDeclarations: session.externalDeclarations,
        }
      );

    case "definition": {
      if (!session.analysis || !session.ast) return [];
      const location = await resolveDefinitionWithLocalFallback({
        line: params.lineNumber - 1,
        character: params.column - 1,
        session,
        ...context.resolverContext,
      });
      return location ? [location] : [];
    }

    case "references":
      if (!session.analysis || !session.ast) return [];
      return resolveReferencesAcrossFiles(
        {
          line: params.lineNumber - 1,
          character: params.column - 1,
          session,
          ...context.resolverContext,
        },
        Boolean(params.includeDeclaration)
      );

    case "renameLocation":
      if (!session.analysis || !session.ast) return null;
      return resolvePrepareRenameAcrossFiles({
        line: params.lineNumber - 1,
        character: params.column - 1,
        session,
        ...context.resolverContext,
      });

    case "renameEdits":
      if (!session.analysis || !session.ast) return { changes: {} };
      return await resolveRenameAcrossFiles({
        line: params.lineNumber - 1,
        character: params.column - 1,
        session,
        ...context.resolverContext,
      }, params.newName) ?? { changes: {} };

    case "codeActions":
      if (!session.ast) return [];
      return collectCodeActions({
        text: request.snapshot.source,
        ast: session.ast,
        analysis: session.analysis,
        range: params.range,
        diagnostics: params.diagnostics ?? [],
        ...context.resolverContext,
      });

    case "documentHighlights":
      if (!session.analysis) return [];
      return createDocumentHighlights(session.analysis, params.lineNumber - 1, params.column - 1);

    case "linkedEditingRanges": {
      if (!session.analysis) return null;
      const ranges = session.analysis.getRenameRangesAt(params.lineNumber - 1, params.column - 1);
      return ranges.length <= 1 ? null : ranges;
    }

    case "documentSymbols":
      return session.ast ? createDocumentSymbols(session.ast) : [];

    case "foldingRanges":
      return session.ast ? createFoldingRanges(session.ast) : [];

    case "selectionRanges":
      return session.ast
        ? createSelectionRanges(session.ast, params.positions.map((position) => ({
            line: position.lineNumber - 1,
            character: position.column - 1,
          })))
        : [];

    case "inlayHints":
      return !session.ast || !session.analysis
        ? []
        : createInlayHints(session.ast, session.analysis, toLspRange(params.range), context.resolverContext);

    case "semanticTokens": {
      const tokenModifiersByRangeKey = await collectDeprecatedSemanticTokenModifiers({
        ...context.resolverContext,
        session,
      });
      return createSemanticTokens({
        text: request.snapshot.source,
        ast: session.ast,
        analysis: session.analysis,
        ...(params?.range ? { range: toLspRange(params.range) } : {}),
        tokenModifiersByRangeKey,
      })?.data ?? [];
    }

    default:
      throw new Error(`Unknown VexaScript language worker feature: ${feature}`);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  void runFeature(request)
    .then((result) => {
      self.postMessage({ id: request.id, result });
    })
    .catch((error) => {
      self.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
};
