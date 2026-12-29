import "../vexa-ts/cli/localVfs";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { CompletionItem, Connection, Diagnostic, DocumentHighlight, Hover, Location, Range, SemanticTokens, TextDocuments } from "vscode-languageserver/node.js";
import {
  AnalysisSessionCache,
  createAnalysisSession,
  type AnalysisSessionCacheMetrics
} from "../vexa-ts/compiler/editor/analysisSession";
import { collectAllImportedDeclarations } from "../vexa-ts/compiler/editor/importedDeclarations";
import { ensureDomProgram, getDomDeclarationFilePath } from "../vexa-ts/compiler/runtime/domDeclarations";
import { loadAmbientTypesForProject } from "../vexa-ts/compiler/editor/ambientTypesLoader";
import { getProjectIndex, type ProjectIndex } from "../vexa-ts/compiler/editor/projectAnalysis";
import type { ProjectIndexMetrics } from "../vexa-ts/compiler/analysis/projectIndex";
import { uriToFilePath } from "../vexa-ts/compiler/editor/importFixes";
import { startLspServer, type LspServerEnvironment } from "../vexa-ts/compiler/lsp/serverCore";
import { resolve as resolvePath } from "../vexa-ts/compiler/utils/path";
import { loadProject } from "../vexa-ts/compiler/project/project";
import { vfs } from "../vexa-ts/compiler/vfs";
import { recoverSourceForJsxTagCompletion } from "../vexa-ts/compiler/editor/jsxOpening";

type Handler = (...args: unknown[]) => unknown;

interface FakeConnection {
  connection: Connection;
  handlers: Map<string, Handler>;
  setConfiguration: (value: unknown) => void;
}

interface FakeDocuments {
  documents: TextDocuments<TextDocument>;
  open: (document: TextDocument) => void;
  change: (document: TextDocument) => void;
}

interface StartedWorkspaceServer {
  fakeConnection: FakeConnection;
  fakeDocuments: FakeDocuments;
  projectIndex: ProjectIndex;
  analysisSessions: AnalysisSessionCache;
  auxiliaryMetrics: LspAuxiliaryWorkMetrics;
}

interface LspAuxiliaryWorkMetrics {
  importedDeclarationCollections: number;
  importedAnalysisBuilds: number;
  importedAnalysisCacheHits: number;
  selectiveTypingsBuilds: number;
  selectiveTypingsExactCacheHits: number;
  selectiveTypingsSupersetCacheHits: number;
  typingsFileIndexBuilds: number;
  typingsFileIndexCacheHits: number;
  typingsFileIndexEdgeResolutions: number;
}

export interface LspWorkMetrics extends AnalysisSessionCacheMetrics, ProjectIndexMetrics, LspAuxiliaryWorkMetrics {}

export interface LspOpenSessionResult {
  documentDiagnostics: Diagnostic[];
  workspaceDiagnostics: Diagnostic[];
  definitions: Array<Location | Location[] | null>;
  hovers: Array<Hover | null>;
  documentHighlights: DocumentHighlight[][];
  completions: CompletionItem[][];
  workMetrics: LspWorkMetrics;
  warmWorkMetrics: LspWorkMetrics;
  semanticTokens: SemanticTokens;
  semanticTokensRange: SemanticTokens;
}

export interface LspPositionProbe {
  line: number;
  character: number;
}

function createFakeConnection(): FakeConnection {
  const handlers = new Map<string, Handler>();
  let configuration: unknown = {};

  const register = (name: string) => (handler: Handler) => {
    handlers.set(name, handler);
  };

  const connection = {
    onInitialize: register("initialize"),
    onInitialized: register("initialized"),
    onCompletion: register("completion"),
    onCodeAction: register("codeAction"),
    onCodeActionResolve: register("codeActionResolve"),
    onExecuteCommand: register("executeCommand"),
    onDocumentFormatting: register("documentFormatting"),
    onDocumentRangeFormatting: register("documentRangeFormatting"),
    onDefinition: register("definition"),
    onDeclaration: register("declaration"),
    onTypeDefinition: register("typeDefinition"),
    onImplementation: register("implementation"),
    onDocumentHighlight: register("documentHighlight"),
    onHover: register("hover"),
    onPrepareRename: register("prepareRename"),
    onRenameRequest: register("renameRequest"),
    onReferences: register("references"),
    onSignatureHelp: register("signatureHelp"),
    onDocumentSymbol: register("documentSymbol"),
    onWorkspaceSymbol: register("workspaceSymbol"),
    onCodeLens: register("codeLens"),
    onFoldingRanges: register("foldingRanges"),
    onSelectionRanges: register("selectionRanges"),
    onDocumentOnTypeFormatting: register("documentOnTypeFormatting"),
    onDidChangeConfiguration: register("didChangeConfiguration"),
    onDidChangeWatchedFiles: register("didChangeWatchedFiles"),
    onRequest: (method: string, handler: Handler) => {
      handlers.set(`request:${method}`, handler);
    },
    sendRequest: () => Promise.resolve(undefined),
    workspace: {
      getConfiguration: () => Promise.resolve(configuration)
    },
    console: {
      info: () => undefined,
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined
    },
    languages: {
      diagnostics: {
        on: register("diagnostics"),
        onWorkspace: register("workspaceDiagnostics"),
        refresh: () => Promise.resolve()
      },
      inlayHint: {
        on: register("inlayHint"),
        refresh: () => Promise.resolve()
      },
      onLinkedEditingRange: register("linkedEditingRange"),
      callHierarchy: {
        onPrepare: register("callHierarchyPrepare"),
        onIncomingCalls: register("callHierarchyIncomingCalls"),
        onOutgoingCalls: register("callHierarchyOutgoingCalls")
      },
      semanticTokens: {
        on: register("semanticTokens"),
        onRange: register("semanticTokensRange")
      }
    },
    listen: () => undefined
  };

  return {
    connection: connection as unknown as Connection,
    handlers,
    setConfiguration: (value) => {
      configuration = value;
    }
  };
}

function createFakeDocuments(): FakeDocuments {
  const byUri = new Map<string, TextDocument>();
  const openHandlers: Handler[] = [];
  const changeHandlers: Handler[] = [];

  const documents = {
    get: (uri: string) => byUri.get(uri),
    all: () => [...byUri.values()],
    onDidOpen: (handler: Handler) => {
      openHandlers.push(handler);
    },
    onDidChangeContent: (handler: Handler) => {
      changeHandlers.push(handler);
    },
    onDidClose: () => undefined,
    listen: () => undefined
  };

  return {
    documents: documents as unknown as TextDocuments<TextDocument>,
    open: (document) => {
      byUri.set(document.uri, document);
      for (const handler of openHandlers) handler({ document });
    },
    change: (document) => {
      byUri.set(document.uri, document);
      for (const handler of changeHandlers) handler({ document });
    }
  };
}

async function createWorkspaceAnalysisSessionCache(workspaceRoot: string): Promise<{
  analysisSessions: AnalysisSessionCache;
  projectIndex: ProjectIndex;
  auxiliaryMetrics: LspAuxiliaryWorkMetrics;
  getSessionForFilePath: (filePath: string) => Promise<ReturnType<ProjectIndex["getSessionForFilePath"]> extends Promise<infer T> ? T : never>;
}> {
  const projectIndex = getProjectIndex([workspaceRoot]);
  const auxiliaryMetrics: LspAuxiliaryWorkMetrics = {
    importedDeclarationCollections: 0,
    importedAnalysisBuilds: 0,
    importedAnalysisCacheHits: 0,
    selectiveTypingsBuilds: 0,
    selectiveTypingsExactCacheHits: 0,
    selectiveTypingsSupersetCacheHits: 0,
    typingsFileIndexBuilds: 0,
    typingsFileIndexCacheHits: 0,
    typingsFileIndexEdgeResolutions: 0
  };

  async function getSessionForFilePath(filePath: string) {
    return projectIndex.getSessionForFilePath(resolvePath(filePath));
  }

  const analysisSessions = new AnalysisSessionCache(async (document, baseSession) => {
    const recoveredSource = baseSession.ast ? null : recoverSourceForJsxTagCompletion(document.getText());
    const importAst = baseSession.ast ?? (recoveredSource ? createAnalysisSession(recoveredSource).ast : null);
    if (!importAst) {
      return {
        externalDeclarations: [],
        importedSymbols: new Map(),
        ambientDeclarations: [],
        ambientModuleDeclarations: new Map()
      };
    }

    const filePath = uriToFilePath(document.uri);
    const project = filePath ? await loadProject(filePath) : null;
    const ambientTypes = await loadAmbientTypesForProject(filePath, project?.types ?? []);
    const domDeclarations = (project?.libs ?? []).some((lib) => lib.toLowerCase() === "dom")
      ? (await ensureDomProgram()).body
      : [];
    const domDeclarationLocations = domDeclarations.length === 0
      ? new Map()
      : new Map(domDeclarations.map((statement) => [
          statement,
          {
            filePath: getDomDeclarationFilePath(),
            line: statement.firstToken?.range.start.line ?? 0,
            character: statement.firstToken?.range.start.column ?? 0
          }
        ]));

    const context = {
      uri: document.uri,
      sourceRoots: [workspaceRoot],
      getSessionForFilePath,
      ambientDeclarations: [...domDeclarations, ...ambientTypes.globalDeclarations],
      ambientModuleDeclarations: ambientTypes.moduleDeclarations,
      ambientGlobalDeclarations: ambientTypes.globalDeclarations,
      workCounters: auxiliaryMetrics
    };
    auxiliaryMetrics.importedDeclarationCollections += 1;
    const {
      externalDeclarations,
      externalDeclarationLocations,
      importedSymbols,
      invalidImportedBindings
    } = await collectAllImportedDeclarations(importAst, context);

    return {
      externalDeclarations,
      externalDeclarationLocations,
      importedSymbols,
      invalidImportedBindings,
      ambientDeclarations: [...domDeclarations, ...ambientTypes.globalDeclarations],
      ambientDeclarationLocations: new Map([
        ...domDeclarationLocations,
        ...ambientTypes.globalDeclarationLocations
      ]),
      ambientModuleDeclarations: ambientTypes.moduleDeclarations,
      ambientModuleLocations: ambientTypes.moduleDeclarationLocations
    };
  });

  return {
    analysisSessions,
    projectIndex,
    auxiliaryMetrics,
    getSessionForFilePath
  };
}

async function startWorkspaceServer(workspaceRoot: string): Promise<StartedWorkspaceServer> {
  const fakeConnection = createFakeConnection();
  const fakeDocuments = createFakeDocuments();
  const {
    analysisSessions,
    projectIndex,
    auxiliaryMetrics,
    getSessionForFilePath
  } = await createWorkspaceAnalysisSessionCache(workspaceRoot);

  const environment: LspServerEnvironment = {
    getSourceRoots: () => [workspaceRoot],
    getSessionForFilePath,
    onInitialize: () => undefined,
    onDocumentOpenedOrChanged: (document) => {
      const filePath = uriToFilePath(document.uri);
      if (filePath) {
        projectIndex.upsertOpenDocument(filePath, document.getText()).catch(() => undefined);
      }
    },
    onDocumentClosed: (document) => {
      const filePath = uriToFilePath(document.uri);
      if (filePath) {
        projectIndex.clearOpenDocument(filePath);
        projectIndex.invalidateFile(filePath);
      }
    },
    workspace: {
      refreshDiagnosticsCommand: "vexa.refreshDiagnostics",
      onWatchedFileChanged: (filePath: string) => projectIndex.invalidateFile(filePath)
    }
  };

  startLspServer({
    connection: fakeConnection.connection,
    documents: fakeDocuments.documents,
    analysisSessions,
    environment
  });

  return { fakeConnection, fakeDocuments, projectIndex, analysisSessions, auxiliaryMetrics };
}

function workMetricsSnapshot(server: StartedWorkspaceServer): LspWorkMetrics {
  return {
    ...server.analysisSessions.getMetrics(),
    ...server.projectIndex.getMetrics(),
    ...server.auxiliaryMetrics
  };
}

function workMetricsDelta(after: LspWorkMetrics, before: LspWorkMetrics): LspWorkMetrics {
  return {
    synchronousRequests: after.synchronousRequests - before.synchronousRequests,
    asynchronousRequests: after.asynchronousRequests - before.asynchronousRequests,
    sessionCacheHits: after.sessionCacheHits - before.sessionCacheHits,
    sessionCacheMisses: after.sessionCacheMisses - before.sessionCacheMisses,
    pendingSessionReuses: after.pendingSessionReuses - before.pendingSessionReuses,
    externalCacheHits: after.externalCacheHits - before.externalCacheHits,
    externalCacheMisses: after.externalCacheMisses - before.externalCacheMisses,
    pendingExternalReuses: after.pendingExternalReuses - before.pendingExternalReuses,
    externalResolverRuns: after.externalResolverRuns - before.externalResolverRuns,
    baseSessionBuilds: after.baseSessionBuilds - before.baseSessionBuilds,
    resolvedSessionBuilds: after.resolvedSessionBuilds - before.resolvedSessionBuilds,
    importedDeclarationCollections:
      after.importedDeclarationCollections - before.importedDeclarationCollections,
    importedAnalysisBuilds: after.importedAnalysisBuilds - before.importedAnalysisBuilds,
    importedAnalysisCacheHits: after.importedAnalysisCacheHits - before.importedAnalysisCacheHits,
    selectiveTypingsBuilds: after.selectiveTypingsBuilds - before.selectiveTypingsBuilds,
    selectiveTypingsExactCacheHits:
      after.selectiveTypingsExactCacheHits - before.selectiveTypingsExactCacheHits,
    selectiveTypingsSupersetCacheHits:
      after.selectiveTypingsSupersetCacheHits - before.selectiveTypingsSupersetCacheHits,
    typingsFileIndexBuilds: after.typingsFileIndexBuilds - before.typingsFileIndexBuilds,
    typingsFileIndexCacheHits: after.typingsFileIndexCacheHits - before.typingsFileIndexCacheHits,
    typingsFileIndexEdgeResolutions:
      after.typingsFileIndexEdgeResolutions - before.typingsFileIndexEdgeResolutions,
    sessionRequests: after.sessionRequests - before.sessionRequests,
    indexedDataRequests: after.indexedDataRequests - before.indexedDataRequests,
    openOverrideHits: after.openOverrideHits - before.openOverrideHits,
    openSessionBuilds: after.openSessionBuilds - before.openSessionBuilds,
    pendingOpenSessionReuses:
      after.pendingOpenSessionReuses - before.pendingOpenSessionReuses,
    diskSessionRequests: after.diskSessionRequests - before.diskSessionRequests,
    diskSessionCacheHits: after.diskSessionCacheHits - before.diskSessionCacheHits,
    diskSessionCacheMisses: after.diskSessionCacheMisses - before.diskSessionCacheMisses,
    pendingDiskSessionReuses:
      after.pendingDiskSessionReuses - before.pendingDiskSessionReuses,
    diskStatCalls: after.diskStatCalls - before.diskStatCalls,
    diskReadCalls: after.diskReadCalls - before.diskReadCalls,
    diskSessionBuilds: after.diskSessionBuilds - before.diskSessionBuilds
  };
}

function toFileUri(filePath: string): string {
  return `file://${filePath}`;
}

function fullDocumentRange(document: TextDocument): Range {
  const lines = document.getText().split(/\r?\n/);
  const lastLine = Math.max(lines.length - 1, 0);
  return {
    start: { line: 0, character: 0 },
    end: { line: lastLine, character: lines[lastLine]?.length ?? 0 }
  };
}

export async function openEntrypointInLspSession(
  entrypoint: string,
  workspaceRoot = process.cwd(),
  probes: readonly LspPositionProbe[] = [],
  completionProbes: readonly LspPositionProbe[] = [],
  sourceOverride?: string,
  primeBeforeChange = false,
  collectWarmFeatureMetrics = false
): Promise<LspOpenSessionResult> {
  const source = sourceOverride ?? await vfs().readFile(entrypoint);
  const server = await startWorkspaceServer(workspaceRoot);
  const workBeforeOpen = workMetricsSnapshot(server);
  const uri = toFileUri(entrypoint);

  server.fakeConnection.handlers.get("initialize")!({
    workspaceFolders: [{ uri: toFileUri(workspaceRoot), name: workspaceRoot.split("/").at(-1) ?? "workspace" }],
    initializationOptions: {
      enableInlayHintsParameters: true,
      enableInlayHintsTypes: true,
      enableLspTimings: true
    }
  });
  server.fakeConnection.handlers.get("initialized")!();

  const openedDocument = TextDocument.create(uri, "vexa", 1, source);
  server.fakeDocuments.open(openedDocument);
  await server.projectIndex.upsertOpenDocument(entrypoint, source);

  if (primeBeforeChange) {
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    });
  }

  const changedDocument = TextDocument.create(uri, "vexa", 2, source);
  server.fakeDocuments.change(changedDocument);
  await server.projectIndex.upsertOpenDocument(entrypoint, source);

  server.fakeConnection.setConfiguration({
    inlayHints: { parameters: true, types: true },
    lsp: { timings: { enabled: true } }
  });
  await server.fakeConnection.handlers.get("didChangeConfiguration")!({});

  const range = fullDocumentRange(changedDocument);

  const autoAwaitPromise = server.fakeConnection.handlers.get("request:vexa/autoAwaitDecorations")!({
    textDocument: { uri },
    range
  });
  const inlayHintsPromise = server.fakeConnection.handlers.get("inlayHint")!({
    textDocument: { uri },
    range
  });
  const foldingRangesPromise = server.fakeConnection.handlers.get("foldingRanges")!({
    textDocument: { uri }
  });
  const documentSymbolsPromise = server.fakeConnection.handlers.get("documentSymbol")!({
    textDocument: { uri }
  });
  const documentDiagnosticsPromise = server.fakeConnection.handlers.get("diagnostics")!({
    textDocument: { uri }
  }) as Promise<{ items: Diagnostic[] }>;
  const semanticTokensPromise = server.fakeConnection.handlers.get("semanticTokens")!({
    textDocument: { uri }
  }) as Promise<SemanticTokens>;
  const semanticTokensRangePromise = server.fakeConnection.handlers.get("semanticTokensRange")!({
    textDocument: { uri },
    range
  }) as Promise<SemanticTokens>;
  const workspaceDiagnosticsPromise = server.fakeConnection.handlers.get("workspaceDiagnostics")!({}) as Promise<{
    items: Array<{ uri: string; items: Diagnostic[] }>;
  }>;

  const definitionsPromise = Promise.all(probes.map((position) => Promise.resolve(
    server.fakeConnection.handlers.get("definition")!({ textDocument: { uri }, position })
  ) as Promise<Location | Location[] | null>));
  const requestHovers = (): Promise<Array<Hover | null>> => Promise.all(probes.map(async (position) => {
    return await Promise.resolve(
      server.fakeConnection.handlers.get("hover")!({ textDocument: { uri }, position })
    ) as Hover | null;
  }));
  const hoversPromise = requestHovers();
  const documentHighlightsPromise = Promise.all(probes.map((position) => Promise.resolve(
    server.fakeConnection.handlers.get("documentHighlight")!({ textDocument: { uri }, position })
  ) as Promise<DocumentHighlight[]>));
  const requestCompletions = (): Promise<Array<CompletionItem[]>> => Promise.all(completionProbes.map(async (position) => {
    return await Promise.resolve(
      server.fakeConnection.handlers.get("completion")!({ textDocument: { uri }, position })
    ) as CompletionItem[];
  }));
  const completionsPromise = requestCompletions();
  // Keep the full VS Code-like open burst, but let independent requests overlap
  // so shared analysis/cache work can dedupe through the real server paths.
  const codeActionsPromise = documentDiagnosticsPromise.then((documentDiagnosticReport) =>
    server.fakeConnection.handlers.get("codeAction")!({
      textDocument: { uri },
      range,
      context: {
        diagnostics: documentDiagnosticReport.items,
        only: []
      }
    })
  );

  const [
    ,
    ,
    ,
    ,
    ,
    semanticTokens,
    semanticTokensRange,
    workspaceDiagnosticReport,
    documentDiagnosticReport,
    definitions,
    hoverResults,
    documentHighlights,
    completionResults
  ] = await Promise.all([
    autoAwaitPromise,
    inlayHintsPromise,
    foldingRangesPromise,
    documentSymbolsPromise,
    codeActionsPromise,
    semanticTokensPromise,
    semanticTokensRangePromise,
    workspaceDiagnosticsPromise,
    documentDiagnosticsPromise,
    definitionsPromise,
    hoversPromise,
    documentHighlightsPromise,
    completionsPromise
  ]);
  const workBeforeWarmRequests = workMetricsSnapshot(server);
  if (collectWarmFeatureMetrics) {
    await Promise.all([requestHovers(), requestCompletions()]);
  }
  const workAfterWarmRequests = workMetricsSnapshot(server);

  return {
    documentDiagnostics: documentDiagnosticReport.items,
    workspaceDiagnostics: workspaceDiagnosticReport.items.find((item) => item.uri === uri)?.items ?? [],
    definitions,
    hovers: hoverResults,
    documentHighlights,
    completions: completionResults,
    workMetrics: workMetricsDelta(workBeforeWarmRequests, workBeforeOpen),
    warmWorkMetrics: workMetricsDelta(workAfterWarmRequests, workBeforeWarmRequests),
    semanticTokens,
    semanticTokensRange
  };
}
