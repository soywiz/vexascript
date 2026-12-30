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
  CodeAction,
  Connection,
  Diagnostic,
  InitializeParams,
  Range,
  SemanticTokens,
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
import { collectDiagnosticsFromSession } from "../editor/diagnostics";
import {
  collectCrossFileMemberDiagnostics,
  getCrossFileMemberDiagnosticWorkMetrics
} from "../editor/memberDiagnostics";
import { collectCrossFileTypeDiagnostics, collectModuleNotFoundDiagnostics } from "../editor/crossFileTypeDiagnostics";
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
import { clearAmbientTypesCache } from "../editor/ambientTypesLoader";
import { createAutoAwaitDecorations, type AutoAwaitDecoration } from "../editor/autoAwaitDecorations";
import { createDocumentSymbols, createWorkspaceSymbols } from "../editor/symbols";
export { candidateCharacters } from "../editor/navigation";
import {
  createDocumentSemanticTokens,
  sliceSemanticTokensByRange,
  VEXA_SEMANTIC_TOKENS_LEGEND
} from "../editor/semanticTokens";
import {
  collectDeprecatedSemanticTokenModifiers,
  getDeprecatedSemanticTokenWorkMetrics
} from "../editor/deprecatedSemanticTokens";
import { clearNodeModuleTypingsCache } from "../editor/nodeModulesTypings";
import type { DependencyInstallTarget } from "../editor/installDependencyFixes";
import { createDocumentHighlights, createFoldingRanges, createLinkedEditingRanges, createSelectionRanges } from "../editor/documentFeatures";
import { createOnTypeFormattingEdits } from "../editor/onTypeFormatting";
import { createReferenceCodeLenses } from "../editor/codeLens";
import { prepareCallHierarchy, createIncomingCalls, createOutgoingCalls } from "../editor/callHierarchy";

// Inlined protocol constants so this module never needs runtime imports from
// the environment-specific vscode-languageserver entrypoints.
const TextDocumentSyncKind = { Incremental: 2 } as const;
const DocumentDiagnosticReportKind = { Full: "full" } as const;

export type GetSessionForFilePath = (
  filePath: string,
  requiredName?: string
) => ProjectSessionLike | null | Promise<ProjectSessionLike | null>;

/** Workspace-wide capabilities only available when a file-system workspace exists. */
export interface LspWorkspaceFeatures {
  prepareSharedImports?: (isIdle: () => boolean) => Promise<void>;
  /** Command id advertised via executeCommandProvider that re-publishes diagnostics. */
  refreshDiagnosticsCommand: string;
  /** Command id and Node-only callback used by missing dependency quick fixes. */
  installDependenciesCommand?: string;
  installDependencies?: (target: DependencyInstallTarget) => Promise<void>;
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

const SLOW_LSP_OPERATION_MS = 250;
const SUPER_SLOW_LSP_OPERATION_MS = 750;
const DOCUMENT_DIAGNOSTIC_IDLE_MS = 225;

function waitForDefaultDocumentDiagnosticIdle(remainingMs: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, remainingMs));
}

export function slowLspTimingWarning(operationName: string, durationMs: number): string | null {
  const label = durationMs >= SUPER_SLOW_LSP_OPERATION_MS
    ? "🚨 SUPER SLOW"
    : durationMs >= SLOW_LSP_OPERATION_MS
      ? "⚠️ SLOW"
      : null;
  return label
    ? `${label} ${operationName} took ${durationMs >= 10 ? durationMs.toFixed(1) : durationMs.toFixed(2)}ms`
    : null;
}

export function startLspServer(options: LspServerOptions): void {
  const { connection, documents, analysisSessions, environment } = options;
  const waitForDocumentDiagnosticIdle =
    options.waitForDocumentDiagnosticIdle ?? waitForDefaultDocumentDiagnosticIdle;
  const workspace = environment.workspace;
  let inlayHintsParameters = false;
  let inlayHintsTypes = false;
  let referenceCodeLensEnabled = false;
  let lspTimingsEnabled = false;
  let lspTimingCacheEventsEnabled = false;
  const documentDiagnosticCache = new Map<string, { version: number; promise: Promise<{ items: Diagnostic[]; resultId: string }> }>();
  const workspaceDiagnosticCache = new Map<string, { version: number; promise: Promise<Diagnostic[]> }>();
  const crossFileTypeDiagnosticsCache = new Map<string, { version: number; promise: Promise<Diagnostic[]> }>();
  const deprecatedSemanticTokenModifiersCache = new Map<string, { version: number; promise: Promise<Map<string, number>> }>();
  const workspaceMemberDiagnosticsCache = new Map<string, { version: number; promise: Promise<Diagnostic[]> }>();
  const semanticTokensCache = new Map<string, { version: number; promise: Promise<SemanticTokens> }>();
  const codeActionCache = new Map<string, { version: number; promise: Promise<CodeAction[]> }>();
  const memberCompletions = new MemberCompletionCache();
  const documentSources = new Map<string, string>();
  const diagnosticIdleUntil = new Map<string, number>();
  let workspaceSymbolExports: { uri: string; exports: ReturnType<typeof buildSymbolExports> } | null = null;

  function nowMs(): number {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  }

  function formatDurationMs(durationMs: number): string {
    return durationMs >= 10 ? durationMs.toFixed(1) : durationMs.toFixed(2);
  }

  function logTimingMessage(message: string): void {
    if (lspTimingsEnabled) {
      connection.console.info(`[Timing] ${message}`);
    }
  }

  function logSlowTimingWarning(operationName: string, durationMs: number): void {
    const warning = slowLspTimingWarning(operationName, durationMs);
    if (warning) {
      logTimingMessage(warning);
    }
  }

  async function logTimedOperation<T>(name: string, run: () => Promise<T> | T): Promise<T> {
    const startedAt = nowMs();
    let result: Promise<T> | T;
    try {
      result = run();
    } finally {
      const selfDurationMs = nowMs() - startedAt;
      logTimingMessage(`${name} self ${formatDurationMs(selfDurationMs)}ms`);
      logSlowTimingWarning(`${name} self`, selfDurationMs);
    }
    return await result;
  }

  function logTimedOperationSync<T>(name: string, run: () => T): T {
    const startedAt = nowMs();
    try {
      return run();
    } finally {
      const durationMs = nowMs() - startedAt;
      logTimingMessage(`${name} self ${formatDurationMs(durationMs)}ms`);
      logSlowTimingWarning(`${name} self`, durationMs);
    }
  }

  async function logTimedPhase<T>(operationName: string, phaseName: string, run: () => Promise<T> | T): Promise<T> {
    const startedAt = nowMs();
    const name = `${operationName}::${phaseName}`;
    let result: Promise<T> | T;
    try {
      result = run();
    } finally {
      const selfDurationMs = nowMs() - startedAt;
      logTimingMessage(`${name} self ${formatDurationMs(selfDurationMs)}ms`);
      logSlowTimingWarning(`${name} self`, selfDurationMs);
    }
    return await result;
  }

  function logCacheState(operationName: string, state: "hit" | "miss", version: number): void {
    if (lspTimingCacheEventsEnabled) {
      logTimingMessage(`${operationName} cache ${state} v${version}`);
    }
  }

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
      const remaining = (diagnosticIdleUntil.get(document.uri) ?? 0) - nowMs();
      if (remaining > 0) await waitForDocumentDiagnosticIdle(remaining);
      const current = documents.get(document.uri);
      if (!current) {
        return null;
      }
      if (current.getText() === observedSource) {
        if (coalescedVersions > 0) {
          logTimingMessage(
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
    logTimingMessage(
      `${operationName} work requestedVersion=${document.version} currentVersion=${currentVersion ?? "closed"} `
      + "staleVersionSkips=1 analysisSessionRequests=0"
    );
  }

  function getAnalysisSessionForRequest(operationName: string, document: TextDocument): Promise<AnalysisSession> {
    const before = analysisSessions.getMetrics();
    const startedAt = nowMs();
    const promise = analysisSessions.getForDocumentAsync(document);
    const selfDurationMs = nowMs() - startedAt;
    const after = analysisSessions.getMetrics();
    logTimingMessage([
      `${operationName}::analysisSession self ${formatDurationMs(selfDurationMs)}ms work`,
      `cacheHits=${after.sessionCacheHits - before.sessionCacheHits}`,
      `cacheMisses=${after.sessionCacheMisses - before.sessionCacheMisses}`,
      `pendingReuses=${after.pendingSessionReuses - before.pendingSessionReuses}`,
      `externalCacheHits=${after.externalCacheHits - before.externalCacheHits}`,
      `externalResolverRuns=${after.externalResolverRuns - before.externalResolverRuns}`,
      `baseBuilds=${after.baseSessionBuilds - before.baseSessionBuilds}`,
      `resolvedBuilds=${after.resolvedSessionBuilds - before.resolvedSessionBuilds}`
    ].join(" "));
    logSlowTimingWarning(`${operationName}::analysisSession self`, selfDurationMs);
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
    const name = `analysisSession v${event.version} ${event.build}::${event.phase} self`;
    logTimingMessage(`${name} ${formatDurationMs(event.elapsedMs)}ms`);
    logSlowTimingWarning(name, event.elapsedMs);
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
    documentDiagnosticCache.delete(uri);
    workspaceDiagnosticCache.delete(uri);
    crossFileTypeDiagnosticsCache.delete(uri);
    deprecatedSemanticTokenModifiersCache.delete(uri);
    workspaceMemberDiagnosticsCache.delete(uri);
    for (const key of codeActionCache.keys()) {
      if (key.startsWith(`${uri}|`)) {
        codeActionCache.delete(key);
      }
    }
    for (const key of semanticTokensCache.keys()) {
      if (key.startsWith(`${uri}|`)) {
        semanticTokensCache.delete(key);
      }
    }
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
    documentDiagnosticCache.clear();
    workspaceDiagnosticCache.clear();
    crossFileTypeDiagnosticsCache.clear();
    deprecatedSemanticTokenModifiersCache.clear();
    workspaceMemberDiagnosticsCache.clear();
    semanticTokensCache.clear();
    codeActionCache.clear();
    workspaceSymbolExports = null;
  }

  function invalidateWorkspaceCaches(): void {
    invalidateAllCaches();
    analysisSessions.clear();
    clearNodeModuleTypingsCache();
    clearAmbientTypesCache();
  }

  function featureContext(uri: string) {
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

  async function collectWorkspaceDiagnosticsForDocument(doc: TextDocument): Promise<Diagnostic[]> {
    const session = await getAnalysisSessionForRequest("workspace/diagnostic", doc);
    const [crossFileDiagnostics, crossFileTypeDiagnostics] = await Promise.all([
      getWorkspaceMemberDiagnosticsForDocument(doc, session),
      getCrossFileTypeDiagnosticsForDocument(doc, session)
    ]);
    const sameFileKeys = new Set(
      session.semanticIssues.map((issue) => {
        const token = issue.node.firstToken;
        if (!token) {
          return issue.message;
        }
        return `${token.range.start.line}:${token.range.start.column}:${issue.message}`;
      })
    );
    return [...crossFileDiagnostics, ...crossFileTypeDiagnostics].filter((diagnostic) => {
      const key = `${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.message}`;
      return !sameFileKeys.has(key);
    });
  }

  async function getCrossFileTypeDiagnosticsForDocument(
    doc: TextDocument,
    session?: AnalysisSession
  ): Promise<Diagnostic[]> {
    const cached = crossFileTypeDiagnosticsCache.get(doc.uri);
    if (cached && cached.version === doc.version) {
      logCacheState("crossFileTypeDiagnostics", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("crossFileTypeDiagnostics", "miss", doc.version);
    const promise = (async () => {
      const resolvedSession = session ?? await logTimedPhase("crossFileTypeDiagnostics", "analysisSession", () =>
        getAnalysisSessionForRequest("crossFileTypeDiagnostics", doc)
      );
      return logTimedPhase("crossFileTypeDiagnostics", "collect", () =>
        collectCrossFileTypeDiagnostics({
          ...featureContext(doc.uri),
          session: resolvedSession
        })
      );
    })();
    crossFileTypeDiagnosticsCache.set(doc.uri, { version: doc.version, promise });
    return promise;
  }

  async function getWorkspaceMemberDiagnosticsForDocument(
    doc: TextDocument,
    session?: AnalysisSession
  ): Promise<Diagnostic[]> {
    const cached = workspaceMemberDiagnosticsCache.get(doc.uri);
    if (cached && cached.version === doc.version) {
      logCacheState("workspaceMemberDiagnostics", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("workspaceMemberDiagnostics", "miss", doc.version);
    const promise = (async () => {
      const resolvedSession = session ?? await logTimedPhase("workspaceMemberDiagnostics", "analysisSession", () =>
        getAnalysisSessionForRequest("workspaceMemberDiagnostics", doc)
      );
      const before = getCrossFileMemberDiagnosticWorkMetrics();
      const diagnostics = await logTimedPhase("workspaceMemberDiagnostics", "collect", () =>
        collectCrossFileMemberDiagnostics({
          ...featureContext(doc.uri),
          session: resolvedSession
        })
      );
      const after = getCrossFileMemberDiagnosticWorkMetrics();
      logTimingMessage([
        "workspaceMemberDiagnostics work",
        `members=${after.memberExpressionsVisited - before.memberExpressionsVisited}`,
        `analysisSkips=${after.analyzedMemberSkips - before.analyzedMemberSkips}`,
        `unsupportedReceiverSkips=${after.unsupportedReceiverSkips - before.unsupportedReceiverSkips}`,
        `unknownReceiverSkips=${after.unknownReceiverSkips - before.unknownReceiverSkips}`,
        `unsupportedReceiverChainSkips=${after.unsupportedReceiverChainSkips - before.unsupportedReceiverChainSkips}`,
        `objectTypes=${after.objectTypeResolutions - before.objectTypeResolutions}`,
        `unresolvedObjectTypeSkips=${after.unresolvedObjectTypeSkips - before.unresolvedObjectTypeSkips}`,
        `classes=${after.classResolutions - before.classResolutions}`,
        `membersResolved=${after.memberResolutions - before.memberResolutions}`,
        `extensions=${after.extensionResolutions - before.extensionResolutions}`,
        `diagnostics=${after.diagnostics - before.diagnostics}`
      ].join(" "));
      return diagnostics;
    })();
    workspaceMemberDiagnosticsCache.set(doc.uri, { version: doc.version, promise });
    return promise;
  }

  async function getDeprecatedSemanticTokenModifiers(
    doc: TextDocument,
    session?: AnalysisSession
  ): Promise<Map<string, number>> {
    const cached = deprecatedSemanticTokenModifiersCache.get(doc.uri);
    if (cached && cached.version === doc.version) {
      logCacheState("deprecatedSemanticTokenModifiers", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("deprecatedSemanticTokenModifiers", "miss", doc.version);
    const promise = (async () => {
      const resolvedSession = session ?? await logTimedPhase("deprecatedSemanticTokenModifiers", "analysisSession", () =>
        getAnalysisSessionForRequest("deprecatedSemanticTokenModifiers", doc)
      );
      const before = getDeprecatedSemanticTokenWorkMetrics();
      const modifiers = await logTimedPhase("deprecatedSemanticTokenModifiers", "collect", () =>
        collectDeprecatedSemanticTokenModifiers({
          ...featureContext(doc.uri),
          session: resolvedSession
        })
      );
      const after = getDeprecatedSemanticTokenWorkMetrics();
      logTimingMessage([
        "deprecatedSemanticTokenModifiers work",
        `members=${after.memberExpressionsVisited - before.memberExpressionsVisited}`,
        `candidates=${after.candidateMemberExpressions - before.candidateMemberExpressions}`,
        `resolutions=${after.uniqueMemberResolutions - before.uniqueMemberResolutions}`,
        `resolutionCacheHits=${after.memberResolutionCacheHits - before.memberResolutionCacheHits}`,
        `declarationNodes=${after.candidateDeclarationNodesVisited - before.candidateDeclarationNodesVisited}`,
        `declarationRootCacheHits=${after.candidateIndexRootCacheHits - before.candidateIndexRootCacheHits}`
      ].join(" "));
      return modifiers;
    })();
    deprecatedSemanticTokenModifiersCache.set(doc.uri, { version: doc.version, promise });
    return promise;
  }

  async function getDocumentDiagnosticArtifacts(doc: TextDocument): Promise<{ items: Diagnostic[]; resultId: string }> {
    const cached = documentDiagnosticCache.get(doc.uri);
    if (cached && cached.version === doc.version) {
      logCacheState("textDocument/diagnostic", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("textDocument/diagnostic", "miss", doc.version);
    const promise = logTimedOperation("textDocument/diagnostic", async () => {
      const session = await logTimedPhase("textDocument/diagnostic", "analysisSession", () =>
        getAnalysisSessionForRequest("textDocument/diagnostic", doc)
      );
      const [moduleNotFoundDiagnostics, crossFileTypeDiagnostics] = await Promise.all([
        logTimedPhase("textDocument/diagnostic", "moduleNotFoundDiagnostics", () =>
          collectModuleNotFoundDiagnostics({
            ...featureContext(doc.uri),
            session
          })
        ),
        logTimedPhase("textDocument/diagnostic", "crossFileTypeDiagnostics", () =>
          getCrossFileTypeDiagnosticsForDocument(doc, session)
        )
      ]);
      const syncDiagnostics = await logTimedPhase("textDocument/diagnostic", "localDiagnostics", () =>
        collectDiagnosticsFromSession(session, doc.getText(), (offset) => doc.positionAt(offset))
      );
      return {
        items: [...syncDiagnostics, ...moduleNotFoundDiagnostics, ...crossFileTypeDiagnostics],
        resultId: String(doc.version)
      };
    });
    documentDiagnosticCache.set(doc.uri, { version: doc.version, promise });
    return promise;
  }

  async function getWorkspaceDiagnosticsForDocument(doc: TextDocument): Promise<Diagnostic[]> {
    const cached = workspaceDiagnosticCache.get(doc.uri);
    if (cached && cached.version === doc.version) {
      logCacheState("workspace/diagnostic", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("workspace/diagnostic", "miss", doc.version);
    const promise = collectWorkspaceDiagnosticsForDocument(doc);
    workspaceDiagnosticCache.set(doc.uri, { version: doc.version, promise });
    return promise;
  }

  connection.onInitialize((params) => {
    const result = logTimedOperationSync("initialize", () => {
      environment.onInitialize?.(params);
      referenceCodeLensEnabled = params.initializationOptions?.enableReferenceCodeLens === true;
      inlayHintsParameters = params.initializationOptions?.enableInlayHintsParameters !== false;
      inlayHintsTypes = params.initializationOptions?.enableInlayHintsTypes !== false;
      lspTimingsEnabled = params.initializationOptions?.enableLspTimings === true;
      lspTimingCacheEventsEnabled =
        lspTimingsEnabled && params.initializationOptions?.enableLspTimingCacheEvents === true;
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
          ...(referenceCodeLensEnabled ? { codeLensProvider: { resolveProvider: false } } : {}),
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
    logTimedOperationSync("textDocument/didOpen", () => {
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
    logTimedOperationSync("textDocument/didChange", () => {
      memberCompletions.invalidate(event.document.uri);
      const source = event.document.getText();
      if (documentSources.get(event.document.uri) === source) {
        diagnosticIdleUntil.delete(event.document.uri);
      } else {
        invalidateImporters(event.document.uri);
        diagnosticIdleUntil.set(event.document.uri, nowMs() + DOCUMENT_DIAGNOSTIC_IDLE_MS);
      }
      documentSources.set(event.document.uri, source);
      invalidateDocumentCaches(event.document.uri);
      environment.onDocumentOpenedOrChanged?.(event.document);
      refreshDiagnostics();
    });
  });
  documents.onDidClose((event) => {
    logTimedOperationSync("textDocument/didClose", () => {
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

  connection.onCompletion((params) => logTimedOperation("textDocument/completion", async () => {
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
    const currentSession = analysisSessions.peekForDocument(doc);
    if (!currentSession) {
      logTimingMessage("textDocument/codeAction work cachedSessionMisses=1 analysisSessionRequests=0");
      return [];
    }
    const key = [
      doc.uri,
      params.range.start.line,
      params.range.start.character,
      params.range.end.line,
      params.range.end.character,
      ...params.context.diagnostics.map((diagnostic) => [
        String(diagnostic.code ?? ""),
        diagnostic.message,
        diagnostic.range.start.line,
        diagnostic.range.start.character,
        diagnostic.range.end.line,
        diagnostic.range.end.character
      ].join(":"))
    ].join("|");
    const cached = codeActionCache.get(key);
    if (cached && cached.version === doc.version) {
      logCacheState("textDocument/codeAction", "hit", doc.version);
      return cached.promise;
    }
    logCacheState("textDocument/codeAction", "miss", doc.version);
    const promise = logTimedOperation("textDocument/codeAction", async () => {
      const session = currentSession;
      if (!session.ast) {
        return [];
      }

      const actions = await logTimedPhase("textDocument/codeAction", "collect", () =>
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
      return actions;
    });
    codeActionCache.set(key, { version: doc.version, promise });
    return promise;
  });

  connection.onCodeActionResolve((action) =>
    logTimedOperationSync("codeAction/resolve", () => resolveDeferredCodeAction(action))
  );

  if (workspace) {
    connection.onExecuteCommand((params) => {
      return logTimedOperation("workspace/executeCommand", async () => {
        if (params.command === workspace.refreshDiagnosticsCommand) {
          invalidateWorkspaceCaches();
          refreshDiagnostics();
          return;
        }
        if (
          params.command === workspace.installDependenciesCommand
          && workspace.installDependencies
        ) {
          const target = params.arguments?.[0] as Partial<DependencyInstallTarget> | undefined;
          if (typeof target?.packageRoot !== "string" || typeof target.packageName !== "string") {
            throw new Error("Invalid dependency installation target");
          }
          await workspace.installDependencies({
            packageRoot: target.packageRoot,
            packageName: target.packageName
          });
          invalidateWorkspaceCaches();
          refreshDiagnostics();
        }
      });
    });
  }

  connection.onDocumentFormatting((params): TextEdit[] => logTimedOperationSync("textDocument/formatting", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return [];
    }

    return [createFullDocumentFormatEdit(doc.getText())];
  }));

  connection.onDocumentRangeFormatting((params): TextEdit[] => logTimedOperationSync("textDocument/rangeFormatting", () => {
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
    logTimedOperation("textDocument/definition", async () => {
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
    logTimedOperation("textDocument/declaration", () => resolveDefinition(params.textDocument.uri, params.position.line, params.position.character))
  );
  connection.onTypeDefinition((params) =>
    logTimedOperation("textDocument/typeDefinition", () => resolveDefinition(params.textDocument.uri, params.position.line, params.position.character))
  );
  connection.onImplementation((params) =>
    logTimedOperation("textDocument/implementation", async () => {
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
    logTimingMessage(method + " work localAnalysisFastPaths=1 analysisSessionRequests=0");
    return createAnalysisSession(doc.getText(), { parserOptions: editorParserOptions(uri) });
  }

  connection.onDocumentHighlight((params) => logTimedOperation("textDocument/documentHighlight", async () => {
    const session = await occurrenceSession(params.textDocument.uri, "textDocument/documentHighlight");
    return session?.analysis
      ? createDocumentHighlights(session.analysis, params.position.line, params.position.character, session.ast ?? undefined)
      : [];
  }));

  connection.languages.onLinkedEditingRange((params) => logTimedOperation("textDocument/linkedEditingRange", async () => {
    const session = await occurrenceSession(params.textDocument.uri, "textDocument/linkedEditingRange");
    return session?.analysis
      ? createLinkedEditingRanges(session.analysis, params.position.line, params.position.character, session.ast ?? undefined)
      : null;
  }));

  connection.onHover((params) => logTimedOperation("textDocument/hover", async () => {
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

  connection.onPrepareRename((params) => logTimedOperation("textDocument/prepareRename", async () => {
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

  connection.onRenameRequest((params) => logTimedOperation("textDocument/rename", async () => {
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
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return {
        kind: DocumentDiagnosticReportKind.Full,
        items: [] as Diagnostic[]
      };
    }
    const cached = documentDiagnosticCache.get(doc.uri);
    const currentDoc = cached?.version === doc.version
      ? doc
      : diagnosticIdleUntil.has(doc.uri)
        ? await currentDocumentAfterDiagnosticIdle(doc)
        : doc;
    if (!currentDoc) {
      return {
        kind: DocumentDiagnosticReportKind.Full,
        items: [] as Diagnostic[]
      };
    }
    diagnosticIdleUntil.delete(currentDoc.uri);
    const { items, resultId } = await getDocumentDiagnosticArtifacts(currentDoc);
    return {
      kind: DocumentDiagnosticReportKind.Full,
      items,
      resultId
    };
  });

  if (workspace) {
    connection.languages.diagnostics.onWorkspace(async () => {
      const docs = documents.all();
      const staleDocs = docs.filter((doc) => {
        const cached = workspaceDiagnosticCache.get(doc.uri);
        return !cached || cached.version !== doc.version;
      });
      if (staleDocs.length > 0) {
        await logTimedOperation("workspace/diagnostic", async () => {
          await Promise.all(staleDocs.map((doc) => getWorkspaceDiagnosticsForDocument(doc)));
        });
      }
      const items = await Promise.all(docs.map(async (doc) => ({
        kind: DocumentDiagnosticReportKind.Full,
        items: await getWorkspaceDiagnosticsForDocument(doc),
        uri: doc.uri,
        version: doc.version,
        resultId: String(doc.version)
      })));

      return { items };
    });
  }

  connection.onReferences((params) => logTimedOperation("textDocument/references", async () => {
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

  connection.onSignatureHelp((params) => logTimedOperation("textDocument/signatureHelp", async () => {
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

  connection.onDocumentSymbol((params) => logTimedOperationSync("textDocument/documentSymbol", () => {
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
    connection.onWorkspaceSymbol((params) => logTimedOperation("workspace/symbol", () => {
      return createWorkspaceSymbols({
        sourceRoots: environment.getSourceRoots(),
        query: params.query ?? ""
      });
    }));
  }

  connection.languages.inlayHint.on((params) => logTimedOperation("textDocument/inlayHint", async () => {
    if (!inlayHintsParameters && !inlayHintsTypes) return [];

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
      { parameters: inlayHintsParameters, types: inlayHintsTypes }
    );
    return documents.get(doc.uri) === doc && doc.version === version ? hints : [];
  }));

  connection.onCodeLens((params) => logTimedOperationSync("textDocument/codeLens", () => {
    if (!referenceCodeLensEnabled) return [];
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const session = analysisSessions.peekForDocument(doc);
    if (!session) return [];
    return session.ast && session.analysis ? createReferenceCodeLenses(session.ast, session.analysis, doc.uri) : [];
  }));

  // Custom request: the editor asks for the lines that receive an implicit `await` so it can render
  // gutter icons (similar to Kotlin's suspend-call markers). Not part of the standard LSP protocol.
  connection.onRequest<AutoAwaitDecoration[] | null, void>(LANGUAGE_AUTO_AWAIT_REQUEST, (params: { textDocument: { uri: string }; range?: Range }) =>
    logTimedOperationSync("vexa/autoAwaitDecorations", () => {
      const doc = documents.get(params.textDocument.uri);
      if (!doc) return [];
      const session = analysisSessions.peekForDocument(doc);
      if (!session) return null;
      if (!session.ast || !session.analysis) return [];
      return createAutoAwaitDecorations(session.ast, session.analysis, params.range);
    })
  );

  connection.onFoldingRanges((params) => logTimedOperationSync("textDocument/foldingRange", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createFoldingRanges(ast) : [];
  }));

  connection.onSelectionRanges((params) => logTimedOperationSync("textDocument/selectionRange", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createSelectionRanges(ast, params.positions) : [];
  }));

  connection.onDocumentOnTypeFormatting((params) =>
    logTimedOperationSync("textDocument/onTypeFormatting", () => {
      const doc = documents.get(params.textDocument.uri);
      return doc ? createOnTypeFormattingEdits(doc.getText(), params.position, params.ch) : [];
    })
  );

  connection.onRequest<TextEdit[], void>("vexa/onTypeFormatting", (params: {
    textDocument: { uri: string };
    position: { line: number; character: number };
    ch: string;
    text?: string;
  }) => logTimedOperationSync("vexa/onTypeFormatting", () => {
    const text = params.text ?? documents.get(params.textDocument.uri)?.getText();
    return text === undefined ? [] : createOnTypeFormattingEdits(text, params.position, params.ch);
  }));

  connection.onDidChangeConfiguration((() => logTimedOperation("workspace/didChangeConfiguration", async () => {
    const config = await connection.workspace.getConfiguration("vexa");
    const newParameters = config?.inlayHints?.parameters !== false;
    const newTypes = config?.inlayHints?.types !== false;
    if (newParameters !== inlayHintsParameters || newTypes !== inlayHintsTypes) {
      inlayHintsParameters = newParameters;
      inlayHintsTypes = newTypes;
      connection.languages.inlayHint.refresh();
    }
    const newCodeLensEnabled = config?.referenceCodeLens?.enabled === true;
    if (newCodeLensEnabled !== referenceCodeLensEnabled) {
      referenceCodeLensEnabled = newCodeLensEnabled;
      connection.sendRequest("workspace/codeLens/refresh");
    }
    lspTimingsEnabled = config?.lsp?.timings?.enabled === true;
    lspTimingCacheEventsEnabled = lspTimingsEnabled && config?.lsp?.timings?.cacheEvents?.enabled === true;
  })) as () => void);

  if (workspace) {
    connection.onDidChangeWatchedFiles((params) => {
      return logTimedOperationSync("workspace/didChangeWatchedFiles", () => {
        invalidateWorkspaceCaches();
        for (const change of params.changes) {
          const filePath = uriToFilePath(change.uri);
          if (filePath) workspace.onWatchedFileChanged(filePath, change.type !== 2); // LSP FileChangeType.Changed
        }
        refreshDiagnostics();
      });
    });
  }

  connection.languages.callHierarchy.onPrepare((params) => logTimedOperationSync("textDocument/prepareCallHierarchy", () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return null;
    const ast = parseSource(doc.getText()).ast;
    return ast ? prepareCallHierarchy(ast, doc.uri, params.position) : null;
  }));

  connection.languages.callHierarchy.onIncomingCalls((params) => logTimedOperationSync("callHierarchy/incomingCalls", () => {
    const doc = documents.get(params.item.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createIncomingCalls(ast, doc.uri, params.item) : [];
  }));

  connection.languages.callHierarchy.onOutgoingCalls((params) => logTimedOperationSync("callHierarchy/outgoingCalls", () => {
    const doc = documents.get(params.item.uri);
    if (!doc) return [];
    const ast = parseSource(doc.getText()).ast;
    return ast ? createOutgoingCalls(ast, doc.uri, params.item) : [];
  }));

  connection.languages.semanticTokens.on(async (params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return { data: [] };
    }
    const currentDoc = await currentDocumentAfterPendingChanges(doc);
    if (!currentDoc) {
      logStaleDocumentRequest("textDocument/semanticTokens/full", doc);
      return { data: [] };
    }
    const resolvedSession = analysisSessions.peekForDocument(currentDoc);
    if (!resolvedSession) {
      logTimingMessage(
        "textDocument/semanticTokens/full work localSyntaxFastPaths=1 analysisSessionRequests=0"
      );
      return createDocumentSemanticTokens(currentDoc);
    }
    const cacheKey = `${currentDoc.uri}|full`;
    const cached = semanticTokensCache.get(cacheKey);
    if (cached && cached.version === currentDoc.version) {
      logCacheState("textDocument/semanticTokens/full", "hit", currentDoc.version);
      return cached.promise;
    }
    logCacheState("textDocument/semanticTokens/full", "miss", currentDoc.version);
    const promise = logTimedOperation("textDocument/semanticTokens/full", async () => {
      const session = await logTimedPhase("textDocument/semanticTokens/full", "analysisSession", () =>
        getAnalysisSessionForRequest("textDocument/semanticTokens/full", currentDoc)
      );
      const tokenModifiersByRangeKey = await logTimedPhase("textDocument/semanticTokens/full", "deprecatedSemanticTokenModifiers", () =>
        getDeprecatedSemanticTokenModifiers(currentDoc, session)
      );
      return logTimedPhase("textDocument/semanticTokens/full", "buildTokens", () =>
        createDocumentSemanticTokens(currentDoc, {
          ast: session.ast,
          analysis: session.analysis,
          tokenModifiersByRangeKey
        })
      );
    });
    semanticTokensCache.set(cacheKey, { version: currentDoc.version, promise });
    return promise;
  });

  connection.languages.semanticTokens.onRange(async (params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return { data: [] };
    }
    const currentDoc = await currentDocumentAfterPendingChanges(doc);
    if (!currentDoc) {
      logStaleDocumentRequest("textDocument/semanticTokens/range", doc);
      return { data: [] };
    }
    const resolvedSession = analysisSessions.peekForDocument(currentDoc);
    if (!resolvedSession) {
      logTimingMessage(
        "textDocument/semanticTokens/range work localSyntaxFastPaths=1 analysisSessionRequests=0"
      );
      return createDocumentSemanticTokens(currentDoc, { range: params.range });
    }
    const cacheKey = `${currentDoc.uri}|range:${params.range.start.line}:${params.range.start.character}:${params.range.end.line}:${params.range.end.character}`;
    const cached = semanticTokensCache.get(cacheKey);
    if (cached && cached.version === currentDoc.version) {
      logCacheState("textDocument/semanticTokens/range", "hit", currentDoc.version);
      return cached.promise;
    }
    const fullCacheKey = `${currentDoc.uri}|full`;
    const cachedFull = semanticTokensCache.get(fullCacheKey);
    if (cachedFull && cachedFull.version === currentDoc.version) {
      logCacheState("textDocument/semanticTokens/range", "hit", currentDoc.version);
      const promise = cachedFull.promise.then((tokens) => sliceSemanticTokensByRange(tokens, params.range));
      semanticTokensCache.set(cacheKey, { version: currentDoc.version, promise });
      return promise;
    }
    logCacheState("textDocument/semanticTokens/range", "miss", currentDoc.version);
    const promise = logTimedOperation("textDocument/semanticTokens/range", async () => {
      const session = await logTimedPhase("textDocument/semanticTokens/range", "analysisSession", () =>
        getAnalysisSessionForRequest("textDocument/semanticTokens/range", currentDoc)
      );
      const tokenModifiersByRangeKey = await logTimedPhase("textDocument/semanticTokens/range", "deprecatedSemanticTokenModifiers", () =>
        getDeprecatedSemanticTokenModifiers(currentDoc, session)
      );
      return logTimedPhase("textDocument/semanticTokens/range", "buildTokens", () =>
        createDocumentSemanticTokens(currentDoc, {
          ast: session.ast,
          analysis: session.analysis,
          range: params.range,
          tokenModifiersByRangeKey
        })
      );
    });
    semanticTokensCache.set(cacheKey, { version: currentDoc.version, promise });
    return promise;
  });

  documents.listen(connection);
  connection.listen();
}
