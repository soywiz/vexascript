import type { Analysis, AnalysisIssue, AnalysisProfileEvent } from "compiler/analysis/Analysis";
import { ExternalDeclarationIndex } from "compiler/analysis/declarationIndex";
import { ExportStatement, ImportStatement, type Program, type Statement } from "compiler/syntax/ast";
import type { ParseIssue, ParserOptions } from "compiler/syntax/parser";
import type { TokenizeError } from "compiler/lexer/tokenizer";
import { compileParsedSource } from "compiler/compile";
import { parseSource, type ParseArtifacts } from "compiler/parse";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ImportProgress } from "./importedDeclarations";
import type { AmbientModuleLocation } from "compiler/modulegraph/ambientTypes";
import {
  inlineTypeImports,
  normalizeImportedSymbolSources,
  type ImportedSymbolResolution
} from "compiler/modulegraph/importedSymbols";
import { monotonicNow } from "compiler/utils/time";
import { extname } from "compiler/utils/path";
import { testTypeDeclarations } from "compiler/runtime/testDeclarations";

export interface DeclarationLocation {
  filePath: string;
  line: number;
  character: number;
}

export interface AnalysisSession {
  source?: string;
  ast: Program | null;
  parserErrors: ParseIssue[];
  semanticIssues: AnalysisIssue[];
  analysis: Analysis | null;
  tokenizeError: TokenizeError | null;
  fatalError: string | null;
  externalDeclarations: Statement[];
  externalDeclarationLocations: ReadonlyMap<Statement, DeclarationLocation>;
  importedSymbols: ReadonlyMap<string, ImportedSymbolResolution>;
  invalidImportedBindings: ReadonlySet<string>;
  ambientDeclarations: Statement[];
  ambientDeclarationLocations: ReadonlyMap<Statement, AmbientModuleLocation>;
  ambientModuleDeclarations: ReadonlyMap<string, Statement[]>;
  ambientModuleLocations: ReadonlyMap<string, AmbientModuleLocation>;
}

export interface AnalysisSessionOptions extends Partial<ResolvedExternals> {
  parserOptions?: ParserOptions;
  profile?: (event: AnalysisProfileEvent) => void;
}

export function editorParserOptions(uri: string): ParserOptions {
  const extension = extname(uri.split(/[?#]/, 1)[0] ?? "").toLowerCase();
  if (extension === ".tsx") return { language: "typescript", jsx: true };
  if (extension === ".ts" || extension === ".mts" || extension === ".cts") return { language: "typescript" };
  return {};
}

export function createAnalysisSession(
  source: string,
  options: AnalysisSessionOptions = {}
): AnalysisSession {
  return analyzeParsedSource(source, parseSource(source, options.parserOptions), options);
}

function analyzeParsedSource(source: string, parsed: ParseArtifacts, options: AnalysisSessionOptions): AnalysisSession {
  const externalDeclarations = options.externalDeclarations ?? [];
  const externalDeclarationLocations = options.externalDeclarationLocations ?? new Map();
  const ambientDeclarations = options.ambientDeclarations ?? [];
  const ambientDeclarationLocations = options.ambientDeclarationLocations ?? new Map();
  const ambientModuleDeclarations = options.ambientModuleDeclarations ?? new Map();
  const ambientModuleLocations = options.ambientModuleLocations ?? new Map();
  const {
    importedSymbols: normalizedImportedSymbols,
    invalidImportedBindings: normalizedInvalidImportedBindings
  } = normalizeImportedSymbolSources({
    importedSymbols: options.importedSymbols,
    invalidImportedBindings: options.invalidImportedBindings
  });
  const artifacts = compileParsedSource(parsed, {
    experimentalDecorators: options.experimentalDecorators === true,
    ...(options.externalDeclarationIndex ? { externalDeclarationIndex: options.externalDeclarationIndex } : {}),
    editorMemberQueries: true,
    externalDeclarations,
    externalDeclarationLocations,
    importedSymbols: normalizedImportedSymbols,
    ambientDeclarations,
    invalidImportedBindings: normalizedInvalidImportedBindings,
    ...(options.profile ? { profile: options.profile } : {})
  });
  return {
    source,
    ast: artifacts.ast,
    parserErrors: artifacts.parserIssues,
    semanticIssues: artifacts.semanticIssues,
    analysis: artifacts.analysis,
    tokenizeError: artifacts.tokenizeError,
    fatalError: artifacts.fatalError,
    externalDeclarations: [...externalDeclarations],
    externalDeclarationLocations,
    importedSymbols: normalizedImportedSymbols,
    invalidImportedBindings: normalizedInvalidImportedBindings,
    ambientDeclarations: [...ambientDeclarations],
    ambientDeclarationLocations,
    ambientModuleDeclarations,
    ambientModuleLocations
  };
}

export function buildAnalysisForSource(source: string): Analysis | null {
  return createAnalysisSession(source).analysis;
}

/**
 * Resolves the imported top-level type declarations that a document depends on,
 * so the per-document analysis can resolve cross-file receivers/members. A first
 * single-file analysis is built (without externals) so the resolver can inspect
 * the document's import statements.
 */
export interface ResolvedExternals {
  externalDeclarationIndex?: ExternalDeclarationIndex;
  experimentalDecorators?: boolean;
  externalDeclarations: Statement[];
  externalDeclarationLocations?: ReadonlyMap<Statement, DeclarationLocation>;
  importedSymbols?: ReadonlyMap<string, ImportedSymbolResolution>;
  invalidImportedBindings?: ReadonlySet<string>;
  ambientDeclarations?: Statement[];
  ambientDeclarationLocations?: ReadonlyMap<Statement, AmbientModuleLocation>;
  ambientModuleDeclarations?: ReadonlyMap<string, Statement[]>;
  ambientModuleLocations?: ReadonlyMap<string, AmbientModuleLocation>;
}

export type ExternalDeclarationsResolver = (
  document: TextDocument,
  session: AnalysisSession,
  progress: ImportProgress
) => ResolvedExternals | Promise<ResolvedExternals>;

export interface AnalysisSessionCacheMetrics {
  synchronousRequests: number;
  asynchronousRequests: number;
  sessionCacheHits: number;
  sessionCacheMisses: number;
  pendingSessionReuses: number;
  externalCacheHits: number;
  externalCacheMisses: number;
  pendingExternalReuses: number;
  externalResolverRuns: number;
  sourceParses: number;
  baseSessionBuilds: number;
  resolvedSessionBuilds: number;
}

export interface AnalysisSessionBuildProfileEvent extends AnalysisProfileEvent {
  uri: string;
  version: number;
  build: "base" | "resolved";
}

export interface AnalysisSessionBuildTotalProfileEvent {
  uri: string;
  version: number;
  build: "base" | "resolved";
  phase: "total";
  elapsedMs: number;
}

export type AnalysisSessionCacheProfileEvent =
  | AnalysisSessionBuildProfileEvent
  | AnalysisSessionBuildTotalProfileEvent;

function emptyAnalysisSessionCacheMetrics(): AnalysisSessionCacheMetrics {
  return {
    synchronousRequests: 0,
    asynchronousRequests: 0,
    sessionCacheHits: 0,
    sessionCacheMisses: 0,
    pendingSessionReuses: 0,
    externalCacheHits: 0,
    externalCacheMisses: 0,
    pendingExternalReuses: 0,
    externalResolverRuns: 0,
    sourceParses: 0,
    baseSessionBuilds: 0,
    resolvedSessionBuilds: 0
  };
}

function externalResolutionKeyFromProgram(source: string, program: Program | null): string | null {
  if (!program) {
    return null;
  }
  const statements = program.body
    .filter((statement) =>
      statement instanceof ImportStatement ||
      (statement instanceof ExportStatement && statement.from !== undefined)
    )
    .map((statement) => {
      const start = statement.firstToken?.range.start.offset;
      const end = statement.lastToken?.range.end.offset;
      return start !== undefined && end !== undefined
        ? source.slice(start, end)
        : "";
    });
  // Inline type references have no top-level import statement or token range.
  if (source.includes("import")) {
    for (const reference of inlineTypeImports(program)) {
      statements.push(JSON.stringify([
        reference.from.value,
        reference.specifiers.map(specifier => specifier.imported.name)
      ]));
    }
  }
  return statements.join("\0");
}

function hasExternals(resolved: ResolvedExternals): boolean {
  return !!(resolved.experimentalDecorators || resolved.externalDeclarations?.length ||
    resolved.externalDeclarationLocations?.size || resolved.importedSymbols?.size ||
    resolved.invalidImportedBindings?.size || resolved.ambientDeclarations?.length ||
    resolved.ambientDeclarationLocations?.size || resolved.ambientModuleDeclarations?.size ||
    resolved.ambientModuleLocations?.size);
}

interface PendingAnalysisSession {
  version: number;
  source: string;
  baseSession: AnalysisSession;
  invalidated?: boolean;
  progress: ImportProgress;
  promise: Promise<AnalysisSession>;
}

interface ExternalResolution {
  key: string;
  dependencies: Set<string>;
  resolved: ResolvedExternals;
}

interface CachedSession {
  uri: string;
  version: number;
  source: string;
  session: AnalysisSession;
  external: ExternalResolution | undefined;
}

export class AnalysisSessionCache {
  private readonly cache = new Map<string, CachedSession>();
  // Pending stores both version and source so no-op version changes can reuse
  // the exact same in-flight semantic work.
  private readonly pending = new Map<string, PendingAnalysisSession>();
  private readonly resolvedExternals = new Map<string, ExternalResolution>();
  // One undo slot across the editor, valid only within the same import graph.
  private previous: CachedSession | undefined;
  private closed = new WeakMap<object, CachedSession>();
  private readonly pendingExternals = new Map<string, { key: string; dependencies: Set<string>; promise: Promise<ResolvedExternals> }>();
  private metrics = emptyAnalysisSessionCacheMetrics();
  private profileObserver: ((event: AnalysisSessionCacheProfileEvent) => void) | undefined;
  private sessionUpdatedObserver: ((document: TextDocument) => void) | undefined;

  constructor(
    private readonly resolveExternalDeclarations?: ExternalDeclarationsResolver
  ) {}

  getMetrics(): Readonly<AnalysisSessionCacheMetrics> {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics = emptyAnalysisSessionCacheMetrics();
  }

  setProfileObserver(observer: ((event: AnalysisSessionCacheProfileEvent) => void) | undefined): void {
    this.profileObserver = observer;
  }

  setSessionUpdatedObserver(observer: ((document: TextDocument) => void) | undefined): void {
    this.sessionUpdatedObserver = observer;
  }

  peekForDocument(document: TextDocument): AnalysisSession | undefined {
    return this.cachedSessionForDocument(document);
  }

  peekPendingForDocument(document: TextDocument): Promise<AnalysisSession> | undefined {
    const pending = this.pending.get(document.uri);
    if (!pending) {
      return undefined;
    }
    return pending.version === document.version || pending.source === document.getText()
      ? pending.promise
      : undefined;
  }

  pendingImports(document: TextDocument): PendingAnalysisSession | undefined {
    const pending = this.pending.get(document.uri);
    return pending?.source === document.getText() ? pending : undefined;
  }

  private createTrackedSession(
    document: TextDocument,
    source: string,
    parsed: ParseArtifacts,
    startedAt: number,
    resolved?: ResolvedExternals
  ): AnalysisSession {
    const build: "base" | "resolved" = resolved ? "resolved" : "base";
    const observer = this.profileObserver;
    const profile = observer
      ? (event: AnalysisProfileEvent) => observer({
          ...event,
          uri: document.uri,
          version: document.version,
          build
        })
      : undefined;
    const options: AnalysisSessionOptions = { ...resolved, ...(profile ? { profile } : {}) };
    if (document.uri.endsWith(".test.vx")) {
      options.ambientDeclarations = [...(options.ambientDeclarations ?? []), ...testTypeDeclarations()];
    }
    const session = analyzeParsedSource(source, parsed, options);
    observer?.({
      uri: document.uri,
      version: document.version,
      build,
      phase: "total",
      elapsedMs: monotonicNow() - startedAt
    });
    return session;
  }

  private cachedSessionForDocument(document: TextDocument): AnalysisSession | undefined {
    const cached = this.cache.get(document.uri);
    if (!cached) {
      return undefined;
    }
    if (cached.version !== document.version && cached.source !== document.getText()) {
      return undefined;
    }
    if (cached.version !== document.version) {
      this.cache.set(document.uri, { ...cached, version: document.version });
    }
    return cached.session;
  }

  private cacheResolvedSession(document: TextDocument, source: string, session: AnalysisSession, external?: ExternalResolution): void {
    const current = this.cache.get(document.uri);
    if (!current || current.version <= document.version) {
      if (current && external && current.external === external) this.previous = current;
      else if (this.previous?.uri === document.uri) this.previous = undefined;
      this.cache.set(document.uri, { uri: document.uri, version: document.version, source, session, external });
      this.sessionUpdatedObserver?.(document);
    }
  }

  private async resolveExternals(
    document: TextDocument,
    baseSession: AnalysisSession,
    resolver: ExternalDeclarationsResolver,
    progress: ImportProgress,
    key: string | null
  ): Promise<ResolvedExternals> {
    if (key === null) {
      this.metrics.externalCacheMisses += 1;
      this.metrics.externalResolverRuns += 1;
      return Promise.resolve(resolver(document, baseSession, progress));
    }
    const pending = this.pendingExternals.get(document.uri);
    if (pending?.key === key) {
      this.metrics.pendingExternalReuses += 1;
      return pending.promise;
    }

    this.metrics.externalCacheMisses += 1;
    this.metrics.externalResolverRuns += 1;

    const dependencies = new Set<string>();
    progress.dependencies = dependencies;
    let promise: Promise<ResolvedExternals>;
    promise = Promise.resolve(resolver(document, baseSession, progress)).then((declarations) => {
      // The immutable declaration trees and their ownership index have the
      // same lifetime. A new import graph always starts with a fresh index.
      const resolved = { ...declarations, externalDeclarationIndex: new ExternalDeclarationIndex() };
      if (this.pendingExternals.get(document.uri)?.promise === promise) {
        this.resolvedExternals.set(document.uri, { key, dependencies, resolved });
      }
      return resolved;
    }).finally(() => {
      if (this.pendingExternals.get(document.uri)?.promise === promise) {
        this.pendingExternals.delete(document.uri);
      }
    });
    this.pendingExternals.set(document.uri, { key, dependencies, promise });
    return promise;
  }

  private startAsyncResolution(
    document: TextDocument,
    baseSession: AnalysisSession,
    parsed: ParseArtifacts,
    key: string | null,
    resolver: ExternalDeclarationsResolver,
    isSnapshot: boolean
  ): Promise<AnalysisSession> {
    const docText = document.getText();
    const docVersion = document.version;
    const docUri = document.uri;
    const progress: ImportProgress = {};
    let pendingPromise: Promise<AnalysisSession> | undefined;
    pendingPromise = (async () => {
      try {
        const resolved = await this.resolveExternals(document, baseSession, resolver, progress, key);
        const session = hasExternals(resolved)
          ? this.createTrackedSession(document, docText, parsed, monotonicNow(), resolved)
          : baseSession;
        this.metrics.resolvedSessionBuilds += 1;
        // TextDocument can be mutated in place or closed while imports load.
        if (this.pending.get(docUri)?.promise === pendingPromise && document.getText() === docText) {
          const external = this.resolvedExternals.get(docUri);
          this.cacheResolvedSession(document, docText, session, external?.resolved === resolved ? external : undefined);
        }
        return session;
      } catch (error) {
        // A worker request must report failure so the client can retry.
        // Background desktop resolution still falls back to local analysis.
        if (isSnapshot) throw error;
        return baseSession;
      } finally {
        const pending = this.pending.get(docUri);
        if (pendingPromise && pending?.version === docVersion && pending.promise === pendingPromise) {
          this.pending.delete(docUri);
        }
      }
    })();
    this.pending.set(docUri, { version: docVersion, source: docText, baseSession, progress, promise: pendingPromise });
    return pendingPromise;
  }

  private getOrStart(document: TextDocument, snapshotResolver?: ExternalDeclarationsResolver): {
    session: AnalysisSession;
    pending?: Promise<AnalysisSession>;
  } {
    const cached = this.cachedSessionForDocument(document);
    if (cached) {
      this.metrics.sessionCacheHits += 1;
      return { session: cached };
    }
    const source = document.getText();
    const pending = this.pending.get(document.uri);
    if (pending?.source === source) {
      this.metrics.pendingSessionReuses += 1;
      return { session: pending.baseSession, pending: pending.promise };
    }
    const external = this.resolvedExternals.get(document.uri);
    const previous = this.previous;
    if (!pending && external && previous?.uri === document.uri && previous.external === external &&
        previous.source === source) {
      this.metrics.sessionCacheHits += 1;
      this.cacheResolvedSession(document, source, previous.session, external);
      return { session: previous.session };
    }

    // One syntax tree serves the import key, local bindings and the final
    // analysis. Each analysis owns its own semantic state.
    this.metrics.sessionCacheMisses += 1;
    const startedAt = monotonicNow();
    this.metrics.sourceParses += 1;
    const parsed = parseSource(source, editorParserOptions(document.uri));
    const resolver = snapshotResolver ?? this.resolveExternalDeclarations;
    const key = resolver ? externalResolutionKeyFromProgram(source, parsed.ast) : null;
    if (external && key === external.key) {
      this.metrics.externalCacheHits += 1;
      const session = this.createTrackedSession(document, source, parsed, startedAt, external.resolved);
      this.metrics.resolvedSessionBuilds += 1;
      this.cacheResolvedSession(document, source, session, external);
      return { session };
    }
    const session = this.createTrackedSession(document, source, parsed, startedAt);
    this.metrics.baseSessionBuilds += 1;
    if (!resolver) {
      this.cacheResolvedSession(document, source, session);
      return { session };
    }
    return { session, pending: this.startAsyncResolution(document, session, parsed, key, resolver, !!snapshotResolver) };
  }

  getForDocument(document: TextDocument): AnalysisSession {
    this.metrics.synchronousRequests += 1;
    const { session, pending } = this.getOrStart(document);
    return pending ? this.cache.get(document.uri)?.session ?? session : session;
  }

  // A snapshot resolver belongs to the calling request. Its owner must
  // replace the cache when dependencies outside the document change.
  async getForDocumentAsync(
    document: TextDocument,
    snapshotResolver?: ExternalDeclarationsResolver
  ): Promise<AnalysisSession> {
    this.metrics.asynchronousRequests += 1;
    const { session, pending } = this.getOrStart(document, snapshotResolver);
    return pending ?? session;
  }

  // Use the same resolver (including ambient types) without publishing a
  // disk snapshot to the live editor if the file opens during resolution.
  async analyzeClosedDocument(document: TextDocument): Promise<AnalysisSession> {
    const isolated = new AnalysisSessionCache(this.resolveExternalDeclarations);
    const session = await isolated.getForDocumentAsync(document, this.resolveExternalDeclarations);
    const entry = isolated.cache.get(document.uri);
    if (entry?.external) this.closed.set(session, entry);
    return session;
  }

  // Only the watched index owns the lifetime of a closed snapshot.
  adoptClosedDocument(document: TextDocument, snapshot: object): void {
    const entry = this.closed.get(snapshot);
    const source = document.getText();
    if (!entry?.external || entry.uri !== document.uri || entry.source !== source) return;
    this.resolvedExternals.set(document.uri, entry.external);
    this.cacheResolvedSession(document, source, entry.session, entry.external);
  }

  invalidateImporters(filePath: string, changedUri: string): string[] {
    const affected = new Set<string>();
    const collect = (entry: { dependencies: Set<string> }, uri: string) => {
      if (uri !== changedUri && entry.dependencies.has(filePath)) affected.add(uri);
    };
    this.resolvedExternals.forEach(collect);
    this.pendingExternals.forEach(collect);
    for (const uri of affected) this.delete(uri);
    return [...affected];
  }

  delete(uri: string): void {
    if (this.previous?.uri === uri) this.previous = undefined;
    this.cache.delete(uri);
    const pending = this.pending.get(uri);
    if (pending) pending.invalidated = true;
    this.pending.delete(uri);
    this.resolvedExternals.delete(uri);
    this.pendingExternals.delete(uri);
  }

  clear(): void {
    this.previous = undefined;
    this.closed = new WeakMap();
    this.cache.clear();
    for (const pending of this.pending.values()) pending.invalidated = true;
    this.pending.clear();
    this.resolvedExternals.clear();
    this.pendingExternals.clear();
  }
}
