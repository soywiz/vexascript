/**
 * Shared LSP request-handler core.
 *
 * Registers every document-lifecycle and request handler that the Node stdio
 * server (`server.ts`) and the browser Web Worker server (`server-browser.ts`)
 * have in common, so the two transports cannot drift apart. Environment
 * differences (workspace source roots, project index lookups, watched-file
 * invalidation, workspace-wide diagnostics/symbols) are injected through
 * {@link LspServerEnvironment}; cross-file feature collectors degrade to
 * single-file behavior when the environment provides no source roots.
 *
 * Protocol constants are inlined (same approach as `diagnostics.ts`) and
 * `vscode-languageserver` is only imported for types, so this module stays
 * loadable from both Node and browser bundles.
 */
import type {
  Connection,
  InitializeParams,
  Range,
  TextDocuments,
  TextEdit
} from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { ProjectIndex, ProjectSessionLike } from "compiler/analysis/projectIndex";
import type { CanonicalSyntax } from "compiler/project/canonicalSyntax";
import { COMPILER_VERSION } from "compiler/compilerVersion";
import {
  LANGUAGE_AUTO_AWAIT_REFRESH_NOTIFICATION,
  LANGUAGE_AUTO_AWAIT_REQUEST
} from "compiler/language";
import { parseSource } from "compiler/parse";
import { AnalysisSessionCache, createAnalysisSession, editorParserOptions } from "../editor/analysisSession";
import type { AnalysisSession } from "../editor/analysisSession";
import { completePendingImport } from "../editor/importedMemberCompletion";
import { MemberCompletionCache } from "../editor/memberCompletionCache";
import { collectCodeActions } from "../editor/codeActionsAggregate";
import { resolveDeferredCodeAction } from "../editor/codeActions";
import { createFullDocumentFormatEdit, createRangeFormatEdit } from "../editor/formatting";
import { buildAmbientModuleSymbolExports, buildSymbolExports, uriToFilePath, type SymbolExport } from "../editor/importFixes";
import { completionSessionOptions, createCompletionItemsForPosition, createKeywordOnlyCompletionItems } from "../editor/completion";
import { isContextualSpaceCompletionPosition } from "../editor/jsxAttributes";
import {
  resolveDefinitionTargetsWithLocalFallback,
  resolveDefinitionWithLocalFallback,
  resolveHoverWithLocalFallback,
  resolveImplementationsAcrossFiles,
  resolvePrepareRenameAcrossFiles,
  resolveReferencesAcrossFiles,
  resolveRenameAcrossFiles
} from "../editor/crossFileNavigation";
import { candidateCharacters } from "../editor/navigation";
import { createSignatureHelp, hasSignatureHelpContext } from "../editor/signatureHelp";
import { createInlayHints } from "../editor/inlayHints";
import { clearAmbientTypesCache } from "compiler/modulegraph/ambientTypes";
import { createAutoAwaitDecorations, type AutoAwaitDecoration } from "../editor/autoAwaitDecorations";
import { createDocumentSymbols, createWorkspaceSymbols } from "../editor/symbols";
export { candidateCharacters } from "../editor/navigation";
import { VEXA_SEMANTIC_TOKENS_LEGEND } from "../editor/semanticTokens";
import { clearNodeModuleTypingsCache } from "compiler/modulegraph/packageTypes";
import { monotonicNow } from "compiler/utils/time";
import { ClientSettings } from "./clientSettings";
import { type DependencyCommands, executeCommand } from "./dependencyCommands";
import { documentReport, workspaceDiagnostics } from "./diagnostics";
import { documentArtifacts, type DocumentArtifacts, type DocumentRequests, type FeatureContext } from "./documentArtifacts";
import { semanticTokens } from "./semanticTokens";
import { Timings } from "./timings";
import { createDocumentHighlights, createFoldingRanges, createLinkedEditingRanges, createSelectionRanges } from "../editor/documentFeatures";
import { createOnTypeFormattingEdits } from "../editor/onTypeFormatting";
import { createReferenceCodeLenses } from "../editor/codeLens";
import { prepareCallHierarchy, createIncomingCalls, createOutgoingCalls } from "../editor/callHierarchy";

// Inlined protocol constants so this module never needs runtime imports from
// the environment-specific vscode-languageserver entrypoints.
const TextDocumentSyncKind = { Incremental: 2 } as const;

export type GetSessionForFilePath = (
  filePath: string,
  requiredName?: string
) => ProjectSessionLike | null | Promise<ProjectSessionLike | null>;

/** Workspace-wide capabilities only available when a file-system workspace exists. */
export interface LspWorkspaceFeatures extends DependencyCommands {
  prepareSharedImports?: (isIdle: () => boolean) => Promise<void>;
  /** Invalidates a changed/removed on-disk file in the workspace index. */
  onWatchedFileChanged: (filePath: string, listingChanged: boolean) => void;
}

export interface LspServerEnvironment {
  /** Workspace folders used by cross-file features; empty in browser workers. */
  getSourceRoots(): string[];
  /** Resolve local imports using the configuration of the requesting document. */
  getBaseUrl?(uri: string): string | undefined;
  getImportMappings?(uri: string): Readonly<Record<string, string>>;
  /** Canonical source spellings used by generated code and normalization fixes. */
  getCanonicalSyntax?(uri: string): CanonicalSyntax;
  /** Resolves the analysis session for a project file; `() => null` without a workspace. */
  getSessionForFilePath: GetSessionForFilePath;
  /** Index that owns both the disk listing and pending editor overlays. */
  getReferenceIndex?(): ProjectIndex;
  /** Called with the raw initialize params before capabilities are computed. */
  onInitialize?(params: InitializeParams): void;
  /** Keeps a workspace index in sync with the open editor documents. */
  onDocumentOpenedOrChanged?(document: TextDocument): void;
  onDocumentClosed?(document: TextDocument): void;
  /** Present when the environment supports workspace diagnostics/symbols (Node server). */
  workspace?: LspWorkspaceFeatures;
}

export interface LspServerOptions {
  connection: Connection;
  documents: TextDocuments<TextDocument>;
  analysisSessions: AnalysisSessionCache;
  environment: LspServerEnvironment;
  waitForDocumentDiagnosticIdle?: (remainingMs: number) => Promise<void>;
}

const DOCUMENT_DIAGNOSTIC_IDLE_MS = 225;

function waitForDefaultDocumentDiagnosticIdle(remainingMs: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, remainingMs));
}
export function startLspServer(options: LspServerOptions): void {
  const { connection, documents, analysisSessions, environment } = options;
  const waitForDocumentDiagnosticIdle =
    options.waitForDocumentDiagnosticIdle ?? waitForDefaultDocumentDiagnosticIdle;
  const workspace = environment.workspace;
  const settings = new ClientSettings();
  const timings = new Timings(connection, settings);
  const artifacts = new Map<string, DocumentArtifacts>();
  const requests: DocumentRequests = { artifacts, timings, analysisSessions, featureContext, getAnalysisSessionForRequest };
  const memberCompletions = new MemberCompletionCache();
  const documentSources = new Map<string, string>();
  const diagnosticIdleUntil = new Map<string, number>();
  let workspaceSymbolExports: { uri: string; exports: ReturnType<typeof buildSymbolExports> } | null = null;

  async function currentDocumentAfterPendingChanges(document: TextDocument): Promise<TextDocument | null> {
    const version = document.version;
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
    const current = documents.get(document.uri);
    return current === document && document.version === version ? document : null;
  }

  async function currentDocumentAfterDiagnosticIdle(document: TextDocument): Promise<TextDocument | null> {
    // The language server updates TextDocument in place. Snapshot the values
    // before waiting, and count quiet time from the edit, including client delay.
    const requestedVersion = document.version;
    let observedSource = document.getText();
    let coalescedVersions = 0;
    while (true) {
      const remaining = (diagnosticIdleUntil.get(document.uri) ?? 0) - monotonicNow();
      if (remaining > 0) await waitForDocumentDiagnosticIdle(remaining);
      const current = documents.get(document.uri);
      if (!current) {
        return null;
      }
      if (current.getText() === observedSource) {
        if (coalescedVersions > 0) {
          timings.logTiming(
            `textDocument/diagnostic work requestedVersion=${requestedVersion} `
            + `analyzedVersion=${current.version} coalescedVersions=${coalescedVersions}`
          );
        }
        return current;
      }
      observedSource = current.getText();
      coalescedVersions += 1;
    }
  }

  function logStaleDocumentRequest(operationName: string, document: TextDocument): void {
    const currentVersion = documents.get(document.uri)?.version;
    timings.logTiming(
      `${operationName} work requestedVersion=${document.version} currentVersion=${currentVersion ?? "closed"} `
      + "staleVersionSkips=1 analysisSessionRequests=0"
    );
  }

  function getAnalysisSessionForRequest(operationName: string, document: TextDocument): Promise<AnalysisSession> {
    const before = analysisSessions.getMetrics();
    const startedAt = monotonicNow();
    const promise = analysisSessions.getForDocumentAsync(document);
    const selfDurationMs = monotonicNow() - startedAt;
    const after = analysisSessions.getMetrics();
    timings.logElapsedTiming(`${operationName}::analysisSession`, selfDurationMs, [
      " work",
      `cacheHits=${after.sessionCacheHits - before.sessionCacheHits}`,
      `cacheMisses=${after.sessionCacheMisses - before.sessionCacheMisses}`,
      `pendingReuses=${after.pendingSessionReuses - before.pendingSessionReuses}`,
      `externalCacheHits=${after.externalCacheHits - before.externalCacheHits}`,
      `externalResolverRuns=${after.externalResolverRuns - before.externalResolverRuns}`,
      `baseBuilds=${after.baseSessionBuilds - before.baseSessionBuilds}`,
      `resolvedBuilds=${after.resolvedSessionBuilds - before.resolvedSessionBuilds}`
    ].join(" "));
    const pending = analysisSessions.pendingImports(document);
    if (!pending) return promise;
    // The consumer can still be on the same version when an unsaved
    // dependency changes. Retry only while the same document is open.
    return promise.then(session =>
      pending.invalidated && documents.get(document.uri) === document && document.getText() === pending.source
        ? getAnalysisSessionForRequest(operationName, document)
        : session
    );
  }

  analysisSessions.setProfileObserver((event) => {
    timings.logElapsedTiming(`analysisSession v${event.version} ${event.build}::${event.phase}`, event.elapsedMs);
  });

  function refreshDiagnostics(): void {
    connection.languages.diagnostics.refresh();
  }

  let prepareSharedImports = environment.workspace?.prepareSharedImports;
  analysisSessions.setSessionUpdatedObserver((document) => {
    // Warm packages from known imports only. Building every workspace
    // export here would block the first edit on unrelated syntax.
    if (prepareSharedImports) {
      const prepare = prepareSharedImports;
      prepareSharedImports = undefined;
      const version = document.version;
      const isIdle = () => document.version === version && documents.get(document.uri) === document;
      globalThis.setTimeout(() => {
        if (isIdle()) void prepare(isIdle).catch(() => undefined);
      }, 400);
    }
    refreshDiagnostics();
    const notification = connection.sendNotification?.(LANGUAGE_AUTO_AWAIT_REFRESH_NOTIFICATION, {
      uri: document.uri,
      version: document.version
    });
    void notification?.catch(() => undefined);
  });

  function invalidateDocumentCaches(uri: string): void {
    // Other documents can suggest auto-imports from this buffer before it is saved.
    workspaceSymbolExports = null;
    artifacts.delete(uri);
  }

  function invalidateImporters(uri: string): void {
    const path = uriToFilePath(uri);
    if (!path) return;
    for (const importer of analysisSessions.invalidateImporters(path, uri)) {
      invalidateDocumentCaches(importer);
    }
  }

  function invalidateAllCaches(): void {
    memberCompletions.invalidate();
    artifacts.clear();
    workspaceSymbolExports = null;
  }

  function invalidateWorkspaceCaches(): void {
    invalidateAllCaches();
    analysisSessions.clear();
    clearNodeModuleTypingsCache();
    clearAmbientTypesCache();
  }

  function featureContext(uri: string): FeatureContext {
    const canonicalSyntax = environment.getCanonicalSyntax?.(uri);
    const baseUrl = environment.getBaseUrl?.(uri);
    return {
      uri,
      sourceRoots: environment.getSourceRoots(),
      importMappings: environment.getImportMappings?.(uri) ?? {},
      ...(baseUrl ? { baseUrl } : {}),
      ...(canonicalSyntax ? { canonicalSyntax } : {}),
      ...(environment.getReferenceIndex ? {
        referenceIndex: environment.getReferenceIndex(),
        getClosedAnalysis: (target: string, source: string) =>
          analysisSessions.analyzeClosedDocument(TextDocument.create(target, "vexa", 0, source))
      } : {}),
      getOpenAnalysis: async (target: string) => {
        const document = documents.get(target);
        return document ? getAnalysisSessionForRequest("textDocument/references", document) : undefined;
      },
      getSessionForFilePath: environment.getSessionForFilePath
    };
  }

  function getWorkspaceSymbolExports(uri: string, receiverType?: string): Promise<SymbolExport[]> {
    if (workspaceSymbolExports?.uri === uri) return workspaceSymbolExports.exports;
    const pendingExports = buildSymbolExports(
      environment.getSourceRoots(),
      environment.getImportMappings?.(uri) ?? {},
      receiverType
    );
    // A receiver-specific search cannot populate the complete export list.
    if (!receiverType) workspaceSymbolExports = { uri, exports: pendingExports };
    return pendingExports;
  }

  async function getExportedSymbolsForSession(uri: string, session: AnalysisSession, receiverType?: string) {
    return [
      ...await getWorkspaceSymbolExports(uri, receiverType),
      ...buildAmbientModuleSymbolExports({
        moduleDeclarations: session.ambientModuleDeclarations,
        moduleLocations: session.ambientModuleLocations
      })
    ];
  }

  connection.onInitialize((params) => {
    const result = timings.logOperationTiming("initialize", () => {
      environment.onInitialize?.(params);
      settings.apply(params.initializationOptions);
      return {
        serverInfo: {
          name: "VexaScript",
          version: COMPILER_VERSION
        },
        capabilities: {
          textDocumentSync: TextDocumentSyncKind.Incremental,
          completionProvider: {
            resolveProvider: false,
            triggerCharacters: [".", "@", ":", "$", "#", "/", " ", ",", "<"]
          },
          codeActionProvider: {
            resolveProvider: false
          },
          ...(workspace
            ? {
                executeCommandProvider: {
                  commands: [
                    workspace.refreshDiagnosticsCommand,
                    ...(workspace.installDependenciesCommand && workspace.installDependencies
                      ? [workspace.installDependenciesCommand]
                      : [])
                  ]
                }
              }
            : {}),
          documentFormattingProvider: true,
          documentRangeFormattingProvider: true,
          definitionProvider: true,
          declarationProvider: true,
          typeDefinitionProvider: true,
          implementationProvider: true,
          documentHighlightProvider: true,
          ...(settings.referenceCodeLens ? { codeLensProvider: { resolveProvider: false } } : {}),
          foldingRangeProvider: true,
          selectionRangeProvider: true,
          linkedEditingRangeProvider: true,
          callHierarchyProvider: true,
          diagnosticProvider: {
            interFileDependencies: workspace !== undefined,
            workspaceDiagnostics: workspace !== undefined
          },
          documentOnTypeFormattingProvider: {
            firstTriggerCharacter: "\n",
            moreTriggerCharacter: ["}", ">"]
          },
          hoverProvider: true,
          referencesProvider: true,
          signatureHelpProvider: {
            triggerCharacters: ["(", ","],
            retriggerCharacters: [","]
          },
          documentSymbolProvider: true,
          ...(workspace ? { workspaceSymbolProvider: true } : {}),
          semanticTokensProvider: {
            legend: VEXA_SEMANTIC_TOKENS_LEGEND,
            full: true,
            range: true
          },
          inlayHintProvider: true,
          renameProvider: {
            prepareProvider: true
          }
        }
      };
    });
    return result;
  });

  connection.onInitialized(() => {
    connection.console.info(`VexaScript compiler version: ${COMPILER_VERSION}`);
  });

  documents.onDidOpen((event) => {
    timings.logOperationTiming("textDocument/didOpen", () => {
      memberCompletions.invalidate();
      invalidateImporters(event.document.uri);
      const path = uriToFilePath(event.document.uri);
      const snapshot = path && environment.getReferenceIndex?.().peekClosedAnalysis(path);
      if (snapshot) analysisSessions.adoptClosedDocument(event.document, snapshot);
      documentSources.set(event.document.uri, event.document.getText());
      diagnosticIdleUntil.delete(event.document.uri);
      invalidateDocumentCaches(event.document.uri);
      environment.onDocumentOpenedOrChanged?.(event.document);
      refreshDiagnostics();
    });
  });
  documents.onDidChangeContent((event) => {
    timings.logOperationTiming("textDocument/didChange", () => {
      memberCompletions.invalidate(event.document.uri);
      const source = event.document.getText();
      if (documentSources.get(event.document.uri) === source) {
        diagnosticIdleUntil.delete(event.document.uri);
      } else {
        invalidateImporters(event.document.uri);
        diagnosticIdleUntil.set(event.document.uri, monotonicNow() + DOCUMENT_DIAGNOSTIC_IDLE_MS);
      }
      documentSources.set(event.document.uri, source);
      invalidateDocumentCaches(event.document.uri);
      environment.onDocumentOpenedOrChanged?.(event.document);
      refreshDiagnostics();
    });
  });
  documents.onDidClose((event) => {
    timings.logOperationTiming("textDocument/didClose", () => {
      memberCompletions.invalidate();
      invalidateImporters(event.document.uri);
      documentSources.delete(event.document.uri);
      diagnosticIdleUntil.delete(event.document.uri);
      invalidateDocumentCaches(event.document.uri);
      // The workspace can retain the resolved snapshot before we release it.
      environment.onDocumentClosed?.(event.document);
      analysisSessions.delete(event.document.uri);
      refreshDiagnostics();
    });
  });

  connection.onCompletion((params) => timings.logOperationTiming("textDocument/completion", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return createKeywordOnlyCompletionItems();
    }

    const text = doc.getText();
    const triggerCharacter = params.context?.triggerCharacter;
    if (
      triggerCharacter === " "
      && !isContextualSpaceCompletionPosition(text, params.position.line, params.position.character)
    ) {
      return [];
    }
    const currentDoc = await currentDocumentAfterPendingChanges(doc);
    if (!currentDoc) {
      logStaleDocumentRequest("textDocument/completion", doc);
      return [];
    }
    const offset = currentDoc.offsetAt(params.position);
    const cached = memberCompletions.lookup(currentDoc.uri, text, offset);
    if (cached) return cached;
    const onMemberItems = memberCompletions.capture(currentDoc.uri, text, offset);
    const version = currentDoc.version;
    const isCurrent = () => documents.get(currentDoc.uri) === currentDoc && currentDoc.version === version;
    const fullSession = getAnalysisSessionForRequest("textDocument/completion", currentDoc);
    const pending = analysisSessions.pendingImports(currentDoc);
    if (pending) {
      const early = await completePendingImport(pending, params.position, {
        text, ...featureContext(currentDoc.uri), getExportedSymbols: (receiver?: string) => getWorkspaceSymbolExports(currentDoc.uri, receiver)
      });
      if (early && isCurrent() && analysisSessions.pendingImports(currentDoc) === pending) return early;
    }
    const session = await fullSession;
    if (!isCurrent()) return [];
    const triggerOptions = triggerCharacter ? { triggerCharacter } : {};
    const completionOptions = {
      text,
      // A transient resolution failure returns a local fallback without
      // publishing a session. The next completion must retry that analysis.
      ...(analysisSessions.peekForDocument(currentDoc) === session ? { onMemberItems } : {}),
      ...triggerOptions,
      ...featureContext(currentDoc.uri),
      getExportedSymbols: (receiver?: string) => getExportedSymbolsForSession(currentDoc.uri, session, receiver),
      ...completionSessionOptions(session, currentDoc.uri)
    };
    if (!session.ast) {
      return createCompletionItemsForPosition(
        null,
        params.position.line,
        params.position.character,
        null,
        [],
        completionOptions
      );
    }
    return createCompletionItemsForPosition(
      session.ast,
      params.position.line,
      params.position.character,
      session.analysis,
      [],
      completionOptions
    );
  }));

  connection.onCodeAction(async (params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }
    // Background lightbulb requests stay cache-only. An explicit refactor
    // must work immediately after opening the document or applying an edit.
    const explicit = params.context.triggerKind === 1 ||
      params.context.only?.some(kind => kind === "refactor" || kind.startsWith("refactor."));
    const currentSession = analysisSessions.peekForDocument(doc) ??
      (explicit ? await getAnalysisSessionForRequest("textDocument/codeAction", doc) : undefined);
    if (!currentSession) {
      timings.logTiming("textDocument/codeAction work cachedSessionMisses=1 analysisSessionRequests=0");
      return [];
    }
    const key = [
      params.range.start.line,
      params.range.start.character,
      params.range.end.line,
      params.range.end.character,
      JSON.stringify(params.context.only ?? []),
      ...params.context.diagnostics.map((diagnostic) => [
        String(diagnostic.code ?? ""),
        diagnostic.message,
        diagnostic.range.start.line,
        diagnostic.range.start.character,
        diagnostic.range.end.line,
        diagnostic.range.end.character
      ].join(":"))
    ].join("|");
    const { codeActions } = documentArtifacts(requests, doc);
    const cached = codeActions.get(key);
    timings.logCacheTiming("textDocument/codeAction", cached ? "hit" : "miss", doc.version);
    if (cached) return cached;
    const promise = timings.logOperationTiming("textDocument/codeAction", async () => {
      const session = currentSession;
      if (!session.ast) {
        return [];
      }

      const actions = await timings.logOperationTiming("textDocument/codeAction::collect", () =>
        collectCodeActions({
          ...featureContext(params.textDocument.uri),
          text: doc.getText(),
          ast: session.ast,
          analysis: session.analysis,
          range: params.range,
          diagnostics: params.context.diagnostics,
          getExportedSymbols: (receiver?: string) => getExportedSymbolsForSession(params.textDocument.uri, session, receiver),
          ...(workspace ? { refreshDiagnosticsCommand: workspace.refreshDiagnosticsCommand } : {}),
          ...(workspace?.installDependenciesCommand
            ? { installDependenciesCommand: workspace.installDependenciesCommand }
            : {})
        })
      );

      // Keep edits inline so selecting a quick fix applies it on the first
      // invocation. Some clients display unresolved actions but do not issue a
      // reliable resolve/apply round trip when the user selects one.
      const only = params.context.only;
      return only?.length ? actions.filter(action => only.some(kind =>
        !kind || action.kind === kind || action.kind?.startsWith(kind + ".")
      )) : actions;
    });
    codeActions.set(key, promise);
    return promise;
  });

  connection.onCodeActionResolve((action) =>
    timings.logOperationTiming("codeAction/resolve", () => resolveDeferredCodeAction(action))
  );

  if (workspace) {
    connection.onExecuteCommand(params => timings.logOperationTiming("workspace/executeCommand", () =>
      executeCommand(workspace, params, () => {
        invalidateWorkspaceCaches();
        refreshDiagnostics();
      })
    ));
  }

  connection.onDocumentFormatting((params): TextEdit[] => timings.logOperationTiming("textDocument/formatting", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    return [createFullDocumentFormatEdit(doc.getText())];
  }));

  connection.onDocumentRangeFormatting((params): TextEdit[] => timings.logOperationTiming("textDocument/rangeFormatting", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    return [createRangeFormatEdit(doc.getText(), params.range)];
  }));

  async function resolveDefinition(uri: string, line: number, character: number) {
    const doc = documents.get(uri);
    if (!doc) return null;
    const session = await getAnalysisSessionForRequest("textDocument/navigation", doc);
    if (!session.analysis || !session.ast) return null;
    return await resolveDefinitionWithLocalFallback({
      ...featureContext(uri),
      line,
      character,
      session
    });
  }

  connection.onDefinition((params) =>
    timings.logOperationTiming("textDocument/definition", async () => {
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return null;
      const session = await getAnalysisSessionForRequest("textDocument/navigation", doc);
      if (!session.analysis || !session.ast) return null;
      return resolveDefinitionTargetsWithLocalFallback({
        ...featureContext(params.textDocument.uri),
        line: params.position.line,
        character: params.position.character,
        session
      });
    })
  );
  connection.onDeclaration((params) =>
    timings.logOperationTiming("textDocument/declaration", () => resolveDefinition(params.textDocument.uri, params.position.line, params.position.character))
  );
  connection.onTypeDefinition((params) =>
    timings.logOperationTiming("textDocument/typeDefinition", () => resolveDefinition(params.textDocument.uri, params.position.line, params.position.character))
  );
  connection.onImplementation((params) =>
    timings.logOperationTiming("textDocument/implementation", async () => {
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const session = await getAnalysisSessionForRequest("textDocument/navigation", doc);
      if (!session.analysis || !session.ast) return [];
      return resolveImplementationsAcrossFiles({
        ...featureContext(params.textDocument.uri),
        line: params.position.line,
        character: params.position.character,
        session
      });
    })
  );

  async function occurrenceSession(uri: string, method: string): Promise<AnalysisSession | undefined> {
    const doc = documents.get(uri);
    if (!doc) return undefined;
    const cached = analysisSessions.peekForDocument(doc);
    if (cached) return cached;
    const pending = analysisSessions.peekPendingForDocument(doc);
    if (pending) {
      const version = doc.version;
      const session = await pending;
      return documents.get(uri) === doc && doc.version === version ? session : undefined;
    }
    timings.logTiming(method + " work localAnalysisFastPaths=1 analysisSessionRequests=0");
    return createAnalysisSession(doc.getText(), { parserOptions: editorParserOptions(uri) });
  }

  connection.onDocumentHighlight((params) => timings.logOperationTiming("textDocument/documentHighlight", async () => {
    const session = await occurrenceSession(params.textDocument.uri, "textDocument/documentHighlight");
    return session?.analysis
      ? createDocumentHighlights(session.analysis, params.position.line, params.position.character, session.ast ?? undefined)
      : [];
  }));

  connection.languages.onLinkedEditingRange((params) => timings.logOperationTiming("textDocument/linkedEditingRange", async () => {
    const session = await occurrenceSession(params.textDocument.uri, "textDocument/linkedEditingRange");
    return session?.analysis
      ? createLinkedEditingRanges(session.analysis, params.position.line, params.position.character, session.ast ?? undefined)
      : null;
  }));

  connection.onHover((params) => timings.logOperationTiming("textDocument/hover", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return null;
    }

    const session = await getAnalysisSessionForRequest("textDocument/hover", doc);
    if (!session.analysis || !session.ast) {
      return null;
    }

    return resolveHoverWithLocalFallback({
      ...featureContext(params.textDocument.uri),
      line: params.position.line,
      character: params.position.character,
      session
    });
  }));

  connection.onPrepareRename((params) => timings.logOperationTiming("textDocument/prepareRename", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return null;
    }

    const session = await getAnalysisSessionForRequest("textDocument/prepareRename", doc);
    if (!session.analysis) {
      return null;
    }

    return resolvePrepareRenameAcrossFiles({
      ...featureContext(params.textDocument.uri),
      line: params.position.line,
      character: params.position.character,
      session
    });
  }));

  connection.onRenameRequest((params) => timings.logOperationTiming("textDocument/rename", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return null;
    }

    const session = await getAnalysisSessionForRequest("textDocument/rename", doc);
    if (!session.analysis || !session.ast) {
      return null;
    }

    for (const character of candidateCharacters(params.position.character)) {
      const edit = await resolveRenameAcrossFiles(
        {
          ...featureContext(params.textDocument.uri),
          line: params.position.line,
          character,
          session
        },
        params.newName
      );
      if (edit) {
        return edit;
      }
    }
    return null;
  }));

  connection.languages.diagnostics.on(async (params) => {
    let doc = documents.get(params.textDocument.uri);
    if (doc && diagnosticIdleUntil.has(doc.uri) && !documentArtifacts(requests, doc).diagnostics) {
      doc = await currentDocumentAfterDiagnosticIdle(doc) ?? undefined;
    }
    if (!doc) return { kind: "full", items: [] };
    diagnosticIdleUntil.delete(doc.uri);
    return documentReport(requests, doc);
  });

  if (workspace) {
    connection.languages.diagnostics.onWorkspace(() => workspaceDiagnostics(requests, documents.all()));
  }

  connection.onReferences((params) => timings.logOperationTiming("textDocument/references", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    const session = await getAnalysisSessionForRequest("textDocument/references", doc);
    if (!session.analysis || !session.ast) {
      return [];
    }
    return resolveReferencesAcrossFiles(
      {
        ...featureContext(params.textDocument.uri),
        line: params.position.line,
        character: params.position.character,
        session
      },
      params.context.includeDeclaration
    );
  }));

  connection.onSignatureHelp((params) => timings.logOperationTiming("textDocument/signatureHelp", async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return null;
    }

    const currentDoc = await currentDocumentAfterPendingChanges(doc);
    if (!currentDoc) {
      logStaleDocumentRequest("textDocument/signatureHelp", doc);
      return null;
    }
    const syntax = parseSource(currentDoc.getText()).ast;
    if (!syntax || !hasSignatureHelpContext(syntax, params.position.line, params.position.character)) {
      return null;
    }
    const session = await getAnalysisSessionForRequest("textDocument/signatureHelp", currentDoc);
    if (!session.analysis || !session.ast) {
      return null;
    }

    return createSignatureHelp(
      session.ast,
      session.analysis,
      params.position.line,
      params.position.character,
      {
        ...featureContext(currentDoc.uri),
        ambientDeclarations: session.ambientDeclarations,
        ambientModuleDeclarations: session.ambientModuleDeclarations,
        externalDeclarations: session.externalDeclarations
      }
    );
  }));

  connection.onDocumentSymbol((params) => timings.logOperationTiming("textDocument/documentSymbol", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    const ast = parseSource(doc.getText()).ast;
    if (!ast) {
      return [];
    }

    return createDocumentSymbols(ast);
  }));

  if (workspace) {
    connection.onWorkspaceSymbol((params) => timings.logOperationTiming("workspace/symbol", () => {
      return createWorkspaceSymbols({
        sourceRoots: environment.getSourceRoots(),
        query: params.query ?? ""
      });
    }));
  }

  connection.languages.inlayHint.on((params) => timings.logOperationTiming("textDocument/inlayHint", async () => {
    if (!settings.inlayParameters && !settings.inlayTypes) return [];

    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    const version = doc.version;
    const session = await getAnalysisSessionForRequest("textDocument/inlayHint", doc);
    if (!session.ast || !session.analysis || documents.get(doc.uri) !== doc || doc.version !== version) {
      return [];
    }

    const hints = await createInlayHints(
      session.ast,
      session.analysis,
      params.range,
      featureContext(params.textDocument.uri),
      { parameters: settings.inlayParameters, types: settings.inlayTypes }
    );
    return documents.get(doc.uri) === doc && doc.version === version ? hints : [];
  }));

  connection.onCodeLens((params) => timings.logOperationTiming("textDocument/codeLens", () => {
    if (!settings.referenceCodeLens) return [];
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const session = analysisSessions.peekForDocument(doc);
    if (!session) return [];
    return session.ast && session.analysis ? createReferenceCodeLenses(session.ast, session.analysis, doc.uri) : [];
  }));

  // Custom request: the editor asks for the lines that receive an implicit `await` so it can render
  // gutter icons (similar to Kotlin's suspend-call markers). Not part of the standard LSP protocol.
  connection.onRequest<AutoAwaitDecoration[] | null, void>(LANGUAGE_AUTO_AWAIT_REQUEST, (params: { textDocument: { uri: string }; range?: Range }) =>
    timings.logOperationTiming("vexa/autoAwaitDecorations", () => {
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const session = analysisSessions.peekForDocument(doc);
      if (!session) return null;
      if (!session.ast || !session.analysis) return [];
      return createAutoAwaitDecorations(session.ast, session.analysis, params.range);
    })
  );

  connection.onFoldingRanges((params) => timings.logOperationTiming("textDocument/foldingRange", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createFoldingRanges(ast) : [];
  }));

  connection.onSelectionRanges((params) => timings.logOperationTiming("textDocument/selectionRange", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createSelectionRanges(ast, params.positions) : [];
  }));

  connection.onDocumentOnTypeFormatting((params) =>
    timings.logOperationTiming("textDocument/onTypeFormatting", () => {
      const doc = documents.get(params.textDocument.uri);
      return doc ? createOnTypeFormattingEdits(doc.getText(), params.position, params.ch) : [];
    })
  );

  connection.onRequest<TextEdit[], void>("vexa/onTypeFormatting", (params: {
    textDocument: { uri: string };
    position: { line: number; character: number };
    ch: string;
    text?: string;
  }) => timings.logOperationTiming("vexa/onTypeFormatting", () => {
    const text = params.text ?? documents.get(params.textDocument.uri)?.getText();
    return text === undefined ? [] : createOnTypeFormattingEdits(text, params.position, params.ch);
  }));

  connection.onDidChangeConfiguration(() =>
    timings.logOperationTiming("workspace/didChangeConfiguration", () => settings.requestConfiguration(connection))
  );

  if (workspace) {
    connection.onDidChangeWatchedFiles((params) => {
      return timings.logOperationTiming("workspace/didChangeWatchedFiles", () => {
        invalidateWorkspaceCaches();
        for (const change of params.changes) {
          const filePath = uriToFilePath(change.uri);
          if (filePath) workspace.onWatchedFileChanged(filePath, change.type !== 2); // LSP FileChangeType.Changed
        }
        refreshDiagnostics();
      });
    });
  }

  connection.languages.callHierarchy.onPrepare((params) => timings.logOperationTiming("textDocument/prepareCallHierarchy", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return null;
    const ast = parseSource(doc.getText()).ast;
    return ast ? prepareCallHierarchy(ast, doc.uri, params.position) : null;
  }));

  connection.languages.callHierarchy.onIncomingCalls((params) => timings.logOperationTiming("callHierarchy/incomingCalls", () => {
    const doc = documents.get(params.item.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createIncomingCalls(ast, doc.uri, params.item) : [];
  }));

  connection.languages.callHierarchy.onOutgoingCalls((params) => timings.logOperationTiming("callHierarchy/outgoingCalls", () => {
    const doc = documents.get(params.item.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createOutgoingCalls(ast, doc.uri, params.item) : [];
  }));

  async function requestTokens(uri: string, range?: Range) {
    const doc = documents.get(uri);
    if (!doc) return { data: [] };
    const current = await currentDocumentAfterPendingChanges(doc);
    if (!current) {
      logStaleDocumentRequest(range ? "textDocument/semanticTokens/range" : "textDocument/semanticTokens/full", doc);
      return { data: [] };
    }
    return semanticTokens(requests, current, range);
  }

  connection.languages.semanticTokens.on(params => requestTokens(params.textDocument.uri));
  connection.languages.semanticTokens.onRange(params => requestTokens(params.textDocument.uri, params.range));

  documents.listen(connection);
  connection.listen();
}
