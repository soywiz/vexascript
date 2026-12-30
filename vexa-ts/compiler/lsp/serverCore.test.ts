import {
  assert,
  describe,
  fileURLToPath,
  it,
  join,
  mkdir,
  mkdtemp,
  pathToFileURL,
  rm,
  tmpdir,
  writeFile
} from "../test/expect";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { Connection, Range, TextDocuments } from "vscode-languageserver/node.js";
import { COMPILER_VERSION } from "compiler/compilerVersion";
import { AnalysisSessionCache, createAnalysisSession } from "../editor/analysisSession";
import { sourceWithCursor } from "compiler/test/sourceWithCursor";
import { readParitySource } from "../test/parityProtocol";
import { parseSource } from "compiler/parse";
import { VEXA_SEMANTIC_TOKENS_LEGEND } from "../editor/semanticTokens";
import { collectAllImportedDeclarations } from "../editor/importedDeclarations";
import {
  getDeprecatedSemanticTokenWorkMetrics,
  resetDeprecatedSemanticTokenWorkMetrics
} from "../editor/deprecatedSemanticTokens";
import {
  getCrossFileMemberDiagnosticWorkMetrics,
  resetCrossFileMemberDiagnosticWorkMetrics
} from "../editor/memberDiagnostics";
import { getProjectIndex, type ProjectIndex } from "../editor/projectAnalysis";
import { resolve as resolvePath } from "compiler/utils/path";
import {
  candidateCharacters,
  startLspServer,
  type LspServerEnvironment
} from "./serverCore";
import { slowLspTimingWarning } from "./timings";

type Handler = (...args: unknown[]) => unknown;

interface FakeConnection {
  connection: Connection;
  handlers: Map<string, Handler>;
  diagnosticsRefreshes: () => number;
  inlayHintRefreshes: () => number;
  sentNotifications: Array<{ method: string; params: unknown }>;
  sentRequests: string[];
  infoMessages: string[];
  listened: () => boolean;
  setConfiguration: (value: unknown) => void;
}

function createFakeConnection(): FakeConnection {
  const handlers = new Map<string, Handler>();
  const sentRequests: string[] = [];
  const sentNotifications: Array<{ method: string; params: unknown }> = [];
  const infoMessages: string[] = [];
  let diagnosticsRefreshes = 0;
  let inlayHintRefreshes = 0;
  let listened = false;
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
    sendRequest: (method: string) => {
      sentRequests.push(method);
      return Promise.resolve(undefined);
    },
    sendNotification: (method: string, params: unknown) => {
      sentNotifications.push({ method, params });
      return Promise.resolve(undefined);
    },
    workspace: {
      getConfiguration: () => Promise.resolve(configuration)
    },
    console: {
      info: (message: string) => {
        infoMessages.push(message);
      },
      log: (message: string) => {
        infoMessages.push(message);
      },
      warn: () => undefined,
      error: () => undefined
    },
    languages: {
      diagnostics: {
        on: register("diagnostics"),
        onWorkspace: register("workspaceDiagnostics"),
        refresh: () => {
          diagnosticsRefreshes += 1;
          return Promise.resolve();
        }
      },
      inlayHint: {
        on: register("inlayHint"),
        refresh: () => {
          inlayHintRefreshes += 1;
          return Promise.resolve();
        }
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
    listen: () => {
      listened = true;
    }
  };

  return {
    connection: connection as unknown as Connection,
    handlers,
    diagnosticsRefreshes: () => diagnosticsRefreshes,
    inlayHintRefreshes: () => inlayHintRefreshes,
    sentNotifications,
    sentRequests,
    infoMessages,
    listened: () => listened,
    setConfiguration: (value) => {
      configuration = value;
    }
  };
}

interface FakeDocuments {
  documents: TextDocuments<TextDocument>;
  open: (document: TextDocument) => void;
  change: (document: TextDocument) => void;
  close: (document: TextDocument) => void;
  listened: () => boolean;
}

function createFakeDocuments(): FakeDocuments {
  const byUri = new Map<string, TextDocument>();
  const openHandlers: Handler[] = [];
  const changeHandlers: Handler[] = [];
  const closeHandlers: Handler[] = [];
  let listened = false;

  const documents = {
    get: (uri: string) => byUri.get(uri),
    all: () => [...byUri.values()],
    onDidOpen: (handler: Handler) => {
      openHandlers.push(handler);
    },
    onDidChangeContent: (handler: Handler) => {
      changeHandlers.push(handler);
    },
    onDidClose: (handler: Handler) => {
      closeHandlers.push(handler);
    },
    listen: () => {
      listened = true;
    }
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
    },
    close: (document) => {
      byUri.delete(document.uri);
      for (const handler of closeHandlers) handler({ document });
    },
    listened: () => listened
  };
}

const WORKSPACE_ONLY_HANDLERS = new Set([
  "executeCommand",
  "workspaceSymbol",
  "workspaceDiagnostics",
  "didChangeWatchedFiles"
]);

interface StartedServer {
  fakeConnection: FakeConnection;
  fakeDocuments: FakeDocuments;
  analysisSessions: AnalysisSessionCache;
  environmentEvents: string[];
}

function startServer(
  withWorkspace: boolean,
  waitForDocumentDiagnosticIdle: () => Promise<void> = async () => undefined,
  analysisSessions = new AnalysisSessionCache()
): StartedServer {
  const fakeConnection = createFakeConnection();
  const fakeDocuments = createFakeDocuments();
  const environmentEvents: string[] = [];
  const environment: LspServerEnvironment = {
    getSourceRoots: () => [],
    getSessionForFilePath: () => null,
    onDocumentOpenedOrChanged: (document) => {
      environmentEvents.push(`open-or-change:${document.uri}`);
    },
    onDocumentClosed: (document) => {
      environmentEvents.push(`close:${document.uri}`);
    },
    ...(withWorkspace
      ? {
          workspace: {
            refreshDiagnosticsCommand: "vexa.refreshDiagnostics",
            installDependenciesCommand: "vexa.installDependencies",
            installDependencies: async (target: { packageRoot: string; packageName: string }) => {
              environmentEvents.push(`install:${target.packageName}:${target.packageRoot}`);
            },
            onWatchedFileChanged: (filePath: string) => {
              environmentEvents.push(`watched:${filePath}`);
            }
          }
        }
      : {})
  };

  startLspServer({
    connection: fakeConnection.connection,
    documents: fakeDocuments.documents,
    analysisSessions,
    waitForDocumentDiagnosticIdle,
    environment
  });

  return { fakeConnection, fakeDocuments, analysisSessions, environmentEvents };
}

function openedDocument(server: StartedServer, source: string, uri = "file:///workspace/main.vx"): TextDocument {
  const document = TextDocument.create(uri, "vexa", 1, source);
  server.fakeDocuments.open(document);
  return document;
}

function decodeSemanticTokenModifierBits(data: number[]): Array<{ line: number; character: number; length: number; modifierBits: number }> {
  const decoded: Array<{ line: number; character: number; length: number; modifierBits: number }> = [];
  let line = 0;
  let character = 0;
  for (let index = 0; index + 4 < data.length; index += 5) {
    line += data[index]!;
    character = data[index] === 0 ? character + data[index + 1]! : data[index + 1]!;
    decoded.push({
      line,
      character,
      length: data[index + 2]!,
      modifierBits: data[index + 4]!
    });
  }
  return decoded;
}

async function createWorkspaceAnalysisSessionCache(workspaceRoot: string): Promise<{
  analysisSessions: AnalysisSessionCache;
  projectIndex: ProjectIndex;
  getSessionForFilePath: (filePath: string) => Promise<Awaited<ReturnType<ProjectIndex["getSessionForFilePath"]>>>;
}> {
  const projectIndex = getProjectIndex([workspaceRoot]);

  async function getSessionForFilePath(filePath: string, requiredName?: string) {
    return projectIndex.getSessionForFilePath(resolvePath(filePath), requiredName);
  }

  const analysisSessions = new AnalysisSessionCache(async (document, baseSession, progress) => {
    if (!baseSession.ast) {
      return {
        externalDeclarations: [],
        importedSymbols: new Map(),
        ambientDeclarations: [],
        ambientModuleDeclarations: new Map()
      };
    }

    const { externalDeclarations, importedSymbols, invalidImportedBindings } =
      await collectAllImportedDeclarations(baseSession.ast, {
        progress,
        uri: document.uri,
        sourceRoots: [workspaceRoot],
        getSessionForFilePath,
        ambientModuleDeclarations: new Map(),
        ambientGlobalDeclarations: []
      });

    return {
      externalDeclarations,
      importedSymbols,
      invalidImportedBindings,
      ambientDeclarations: [],
      ambientDeclarationLocations: new Map(),
      ambientModuleDeclarations: new Map(),
      ambientModuleLocations: new Map()
    };
  });

  return {
    analysisSessions,
    projectIndex,
    getSessionForFilePath
  };
}

async function startWorkspaceBackedServer(workspaceRoot: string): Promise<StartedServer> {
  const fakeConnection = createFakeConnection();
  const fakeDocuments = createFakeDocuments();
  const environmentEvents: string[] = [];
  const { analysisSessions, projectIndex, getSessionForFilePath } = await createWorkspaceAnalysisSessionCache(workspaceRoot);

  const environment: LspServerEnvironment = {
    getSourceRoots: () => [workspaceRoot],
    getReferenceIndex: () => projectIndex,
    getSessionForFilePath,
    onDocumentOpenedOrChanged: (document) => {
      environmentEvents.push(`open-or-change:${document.uri}`);
      const filePath = document.uri.startsWith("file:") ? fileURLToPath(document.uri) : null;
      if (filePath) {
        projectIndex.upsertOpenDocument(filePath, document.getText()).catch(() => undefined);
      }
    },
    onDocumentClosed: (document) => {
      environmentEvents.push(`close:${document.uri}`);
      const filePath = document.uri.startsWith("file:") ? fileURLToPath(document.uri) : null;
      if (filePath) {
        projectIndex.clearOpenDocument(filePath);
        projectIndex.invalidateFile(filePath);
      }
    },
    workspace: {
      refreshDiagnosticsCommand: "vexa.refreshDiagnostics",
      installDependenciesCommand: "vexa.installDependencies",
      installDependencies: async (target: { packageRoot: string; packageName: string }) => {
        environmentEvents.push(`install:${target.packageName}:${target.packageRoot}`);
      },
      onWatchedFileChanged: (filePath: string) => {
        environmentEvents.push(`watched:${filePath}`);
        projectIndex.invalidateFile(filePath);
      }
    }
  };

  startLspServer({
    connection: fakeConnection.connection,
    documents: fakeDocuments.documents,
    analysisSessions,
    waitForDocumentDiagnosticIdle: async () => undefined,
    environment
  });

  return { fakeConnection, fakeDocuments, analysisSessions, environmentEvents };
}

describe("LSP server core", () => {
  it("hands a watched disk consumer to the editor without resolving its imports again", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-open-"));
    t.after(() => rm(root, { force: true, recursive: true }));
    const { source, line, character } = sourceWithCursor("class Point(val ^^^x: number)");
    const owner = join(root, "point.vx");
    const client = join(root, "client.vx");
    const consumer = 'import { Point } from "./point.vx"\nval n = Point(1).x';
    await writeFile(owner, source);
    await writeFile(client, consumer);
    const server = await startWorkspaceBackedServer(root);
    getProjectIndex([root]).enableFileWatching();
    const doc = openedDocument(server, source, pathToFileURL(owner).href);
    const search = async () => await server.fakeConnection.handlers.get("references")!({
      textDocument: { uri: doc.uri }, position: { line, character }, context: { includeDeclaration: false }
    }) as Array<{ uri: string; range: Range }>;
    const clientUri = pathToFileURL(client).href;
    assert.deepEqual((await search()).map(ref => ref.uri), [clientUri]);
    const open = openedDocument(server, consumer, clientUri);
    assert.ok(server.analysisSessions.peekForDocument(open)?.importedSymbols.has("Point"));
    server.analysisSessions.resetMetrics();
    server.fakeDocuments.change(TextDocument.create(clientUri, "vexa", 2, "\n" + consumer));
    assert.deepEqual((await search()).map(ref => ref.range.start.line), [2]);
    assert.equal(server.analysisSessions.getMetrics().externalResolverRuns, 0);
    assert.equal(server.analysisSessions.getMetrics().externalCacheHits, 1);
  });

  it("marks LSP timing observations above the slow and super-slow thresholds", () => {
    assert.equal(slowLspTimingWarning("textDocument/completion", 249.9), null);
    assert.equal(
      slowLspTimingWarning("textDocument/completion", 250),
      "⚠️ SLOW textDocument/completion took 250.0ms"
    );
    assert.equal(
      slowLspTimingWarning("textDocument/completion", 750),
      "🚨 SUPER SLOW textDocument/completion took 750.0ms"
    );
  });
  it("registers the same shared handler set for both server environments", () => {
    const node = startServer(true);
    const browser = startServer(false);

    const nodeHandlers = new Set(node.fakeConnection.handlers.keys());
    const browserHandlers = new Set(browser.fakeConnection.handlers.keys());

    for (const name of WORKSPACE_ONLY_HANDLERS) {
      assert.equal(nodeHandlers.has(name), true, `workspace server should register ${name}`);
      assert.equal(browserHandlers.has(name), false, `workspace-less server should not register ${name}`);
    }

    const sharedNodeHandlers = [...nodeHandlers].filter((name) => !WORKSPACE_ONLY_HANDLERS.has(name)).sort();
    assert.deepEqual([...browserHandlers].sort(), sharedNodeHandlers);
    assert.equal(sharedNodeHandlers.includes("request:vexa/autoAwaitDecorations"), true);
    assert.equal(node.fakeConnection.listened(), true);
    assert.equal(node.fakeDocuments.listened(), true);
  });

  it("preserves auto-await decorations until shared diagnostic analysis is ready, then requests a refresh", async () => {
    const server = startServer(false);
    const document = openedDocument(server,
      "async fun fetchValue(): Promise<int> { return 1 }\n" +
      "sync fun main(): void {\n" +
      "  fetchValue()\n" +
      "}\n"
    );
    const decorations = server.fakeConnection.handlers.get("request:vexa/autoAwaitDecorations")!;

    assert.equal(await decorations({ textDocument: { uri: document.uri } }), null);
    assert.equal(server.analysisSessions.getMetrics().baseSessionBuilds, 0);

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    assert.deepEqual(server.fakeConnection.sentNotifications, [{
      method: "vexa/autoAwaitDecorations/refresh",
      params: { uri: document.uri, version: document.version }
    }]);
    const refreshedDecorations = await decorations({ textDocument: { uri: document.uri } }) as Array<{
      range: { start: { line: number } };
    }>;
    assert.deepEqual(refreshedDecorations.map((decoration) => decoration.range.start.line), [2]);
    assert.equal(server.analysisSessions.getMetrics().baseSessionBuilds, 1);
  });

  it("advertises workspace capabilities only when a workspace environment exists", async () => {
    const node = startServer(true);
    const browser = startServer(false);
    const initializeParams = { initializationOptions: { enableReferenceCodeLens: true } };

    const nodeResult = await node.fakeConnection.handlers.get("initialize")!(initializeParams) as {
      capabilities: Record<string, unknown>;
      serverInfo: { name: string; version: string };
    };
    const browserResult = await browser.fakeConnection.handlers.get("initialize")!(initializeParams) as {
      capabilities: Record<string, unknown>;
      serverInfo: { name: string; version: string };
    };

    assert.deepEqual(nodeResult.capabilities["executeCommandProvider"], {
      commands: ["vexa.refreshDiagnostics", "vexa.installDependencies"]
    });
    assert.equal(nodeResult.capabilities["workspaceSymbolProvider"], true);
    assert.deepEqual(nodeResult.capabilities["diagnosticProvider"], {
      interFileDependencies: true,
      workspaceDiagnostics: true
    });

    assert.equal(browserResult.capabilities["executeCommandProvider"], undefined);
    assert.equal(browserResult.capabilities["workspaceSymbolProvider"], undefined);
    assert.deepEqual(browserResult.capabilities["diagnosticProvider"], {
      interFileDependencies: false,
      workspaceDiagnostics: false
    });
    assert.deepEqual(nodeResult.serverInfo, { name: "VexaScript", version: COMPILER_VERSION });
    assert.deepEqual(browserResult.serverInfo, { name: "VexaScript", version: COMPILER_VERSION });

    assert.deepEqual(nodeResult.capabilities["codeLensProvider"], { resolveProvider: false });
    assert.deepEqual(nodeResult.capabilities["completionProvider"], {
      resolveProvider: false,
      triggerCharacters: [".", "@", ":", "$", "#", "/", " ", ",", "<"]
    });
    assert.deepEqual(nodeResult.capabilities["codeActionProvider"], {
      resolveProvider: false
    });
    assert.deepEqual(browserResult.capabilities["completionProvider"], {
      resolveProvider: false,
      triggerCharacters: [".", "@", ":", "$", "#", "/", " ", ",", "<"]
    });
    assert.deepEqual(nodeResult.capabilities["documentOnTypeFormattingProvider"], {
      firstTriggerCharacter: "\n",
      moreTriggerCharacter: ["}", ">"]
    });
    const sharedCapabilities = Object.keys(nodeResult.capabilities).filter(
      (capability) => !["executeCommandProvider", "workspaceSymbolProvider"].includes(capability)
    );
    assert.deepEqual(Object.keys(browserResult.capabilities).sort(), sharedCapabilities.sort());
  });

  it("serves completion and hover through the shared handlers", async () => {
    const server = startServer(false);
    const { source, line, character } = sourceWithCursor([
      "function add(a: number, b: number): number {",
      "  return a + b",
      "}",
      "val total = ad^^^d(1, 2)",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    const completionItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    }) as Array<{ label: string }>;
    assert.equal(completionItems.some((item) => item.label === "add"), true);

    // Guards the full hover chain: the async import-path hover must be awaited
    // (a missing await here used to short-circuit every non-import hover).
    const hover = await server.fakeConnection.handlers.get("hover")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    }) as { contents: { value: string } } | null;
    assert.equal(hover?.contents.value.includes("add"), true);
  });

  it("keeps unrelated workspace syntax out of the first imported member completion", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-first-member-"));
    await writeFile(join(root, "store.vx"), [
      "export interface ReadableStore { read(): string }",
      'export const store: ReadableStore = { read: () => "ok" }'
    ].join("\n"));
    await writeFile(join(root, "enum.vx"), "enum ReadableStore { Wrong }");
    await writeFile(join(root, "unrelated.vx"), "class ReadableStore { wrong(): int { return 1 } }");
    await writeFile(join(root, "extra.vx"), "export fun ReadableStore.inspect(): string { return this.read() }");
    for (let i = 0; i < 6; i++) {
      await writeFile(join(root, `other${i}.vx`), `export class Other${i} {}`);
    }
    const server = await startWorkspaceBackedServer(root);
    const index = getProjectIndex([root]);
    server.fakeConnection.handlers.get("initialized")!({});
    const { source, line, character } = sourceWithCursor('import { store } from "./store"\nstore.^^^read()');
    const doc = openedDocument(server, source, pathToFileURL(join(root, "main.vx")).toString());
    const items = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    }) as Array<{ label: string; additionalTextEdits?: unknown[] }>;
    assert.ok(items.some(item => item.label === "read"));
    assert.ok(!items.some(item => item.label === "Wrong"));
    assert.ok(!items.some(item => item.label === "wrong"));
    assert.ok(items.some(item => item.label === "inspect" && item.additionalTextEdits?.length));
    const first = index.getMetrics();
    assert.ok(first.diskStatCalls <= 1, "only the explicit import needs a file probe");
    assert.equal(first.diskSessionBuilds, 4);
    const all = await index.collectWorkspaceTopLevelDeclarations("Other");
    assert.equal(all.length, 6);
    assert.equal(index.getMetrics().diskReadCalls, first.diskReadCalls);
    assert.equal(index.getMetrics().diskSessionBuilds, 10);
  });

  it("uses the bound receiver before looking for unrelated workspace enums", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-bound-receiver-"));
    await writeFile(join(root, "unrelated.vx"), "enum context { req }");
    await writeFile(join(root, "extensions.vx"), "export fun RequestInfo.inspect(): string { return this.path }");
    const server = await startWorkspaceBackedServer(root);
    const index = getProjectIndex([root]);
    const { source, line, character } = sourceWithCursor([
      "interface RequestInfo { path: string }",
      "interface HandlerContext { req: RequestInfo }",
      "function run(context: HandlerContext) { return context.req.^^^path }"
    ].join("\n"));
    const doc = openedDocument(server, source, pathToFileURL(join(root, "main.vx")).toString());
    const items = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    }) as Array<{ label: string; additionalTextEdits?: unknown[] }>;
    assert.ok(items.some(item => item.label === "path"));
    assert.ok(items.some(item => item.label === "inspect" && item.additionalTextEdits?.length));
    assert.equal(index.getMetrics().diskSessionBuilds, 1);
    assert.equal(index.getMetrics().diskStatCalls, 0);
  });

  it("answers direct imported member requests while diagnostics are still resolving", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-first-"));
    await writeFile(join(root, "values.vx"), [
      "export interface Box { size: number; read(): string }",
      "export const box: Box = { size: 2, read: () => \"hello\" }"
    ].join("\n"));
    const { source, line, character } = sourceWithCursor([
      'import { box as value } from "./values.vx"',
      'value.^^^read()',
      'const broken: number = "wrong"'
    ].join("\n"));
    const uri = pathToFileURL(join(root, "consumer.vx")).toString();
    let finished = false;
    const analysisSessions = new AnalysisSessionCache(async (_doc, base, progress) => {
      // Let the completion join a diagnostic pull already in progress.
      await new Promise(resolve => setTimeout(resolve, 15));
      const externals = await collectAllImportedDeclarations(base.ast!, { uri, progress });
      finished = true;
      return externals;
    });
    const server = startServer(true, undefined, analysisSessions);
    const document = openedDocument(server, source, uri);
    const diagnostics = server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    }) as Promise<{ items: Array<{ message: string }> }>;
    const complete = () => server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri }, position: { line, character }
    }) as Promise<Array<{ label: string }>>;
    const early = await complete();
    assert.ok(early.some(item => item.label === "read"));
    assert.equal(finished, false);
    assert.equal(analysisSessions.peekForDocument(document), undefined);
    const report = await diagnostics;
    assert.ok(report.items.some(item => item.message.includes("number")));
    assert.equal(analysisSessions.getMetrics().externalResolverRuns, 1);
    assert.deepEqual(await complete(), early);
  });

  it("drops pending completions when the document changes during import resolution", async () => {
    const cache = new AnalysisSessionCache(async () => {
      await Promise.resolve();
      server.fakeDocuments.change(TextDocument.update(doc, [{ text: "const other = 1" }], 2));
      return { externalDeclarations: [] };
    });
    const server = startServer(true, undefined, cache);
    const { source, line, character } = sourceWithCursor(
      'import { box } from "./lib"\nconst local = { size: 2 }\nlocal.^^^size'
    );
    const doc = openedDocument(server, source);
    const result = server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    });
    assert.deepEqual(await result, []);
    assert.equal(doc.version, 2);
  });

  it("retries a completion if the imported file changes while loading its types", async () => {
    let calls = 0;
    const cache = new AnalysisSessionCache(async (_doc, _base, progress) => {
      progress.dependencies?.add(fileURLToPath(api.uri));
      const snapshot = api.getText();
      if (++calls === 1) {
        await Promise.resolve();
        server.fakeDocuments.change(TextDocument.update(api, [{ text: "interface Account { email: string }" }], 2));
      }
      return { externalDeclarations: parseSource(snapshot).ast!.body };
    });
    const server = startServer(true, undefined, cache);
    const api = openedDocument(server, "interface Account { name: string }", "file:///workspace/api.vx");
    const { source, line, character } = sourceWithCursor("function show(a: Account) { return a.^^^name }");
    const doc = openedDocument(server, source);
    const items = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    }) as Array<{ label: string }>;
    assert.deepEqual(items.map(item => item.label), ["email"]);
    assert.equal(calls, 2);
    assert.equal(doc.version, 1);
  });

  it("does not request the imported type for a shadowed local", async () => {
    let requested: boolean | undefined;
    const cache = new AnalysisSessionCache(async (_doc, _base, progress) => {
      await Promise.resolve();
      requested = !!progress.member;
      return { externalDeclarations: [] };
    });
    const server = startServer(true, undefined, cache);
    const { source, line, character } = sourceWithCursor(
      'import { box } from "./lib"\nfunction run() { const box = { width: 3 }; return box.^^^width }'
    );
    const doc = openedDocument(server, source);
    const result = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    }) as Array<{ label: string }>;
    assert.equal(requested, false);
    assert.ok(result.some(item => item.label === "width"));
  });

  it("reuses ranged completions at the same cursor and refreshes the edit after a change", async () => {
    const server = startServer(true);
    const uri = "file:///workspace/quoted-member.vx";
    const textDocument = { uri };
    const complete = async (version: number, expression: string) => {
      const { source, line, character } = sourceWithCursor(
        `interface Form { "data-id": number; name: string }\ndeclare const form: Form\n${expression}`
      );
      const doc = TextDocument.create(uri, "vexa", version, source);
      if (version === 1) server.fakeDocuments.open(doc);
      else server.fakeDocuments.change(doc);
      return await server.fakeConnection.handlers.get("completion")!({
        textDocument, position: { line, character }
      }) as Array<{ label: string; textEdit?: { range: { end: { character: number } } } }>;
    };
    const builds = () => server.analysisSessions.getMetrics().asynchronousRequests;
    const all = await complete(1, "form.^^^name");
    const editEnd = (items: typeof all) => items.find(item => item.label === "data-id")?.textEdit?.range.end.character;
    assert.equal(editEnd(all), "form.name".length);
    assert.deepEqual(await complete(2, "form.^^^name"), all);
    assert.equal(builds(), 1);
    assert.equal(editEnd(await complete(3, "form.^^^da")), "form.da".length);
    assert.equal(builds(), 2);
    assert.equal(editEnd(await complete(4, "form.d^^^a")), "form.da".length);
    assert.equal(builds(), 3);
  });

  it("filters a member list across prefix edits without rechecking the file", async () => {
    const server = startServer(true);
    const uri = "file:///workspace/member.vx";
    const textDocument = { uri };
    let version = 0;
    async function complete(expression: string, type = "name: string") {
      const { source, line, character } = sourceWithCursor(
        `class Account { ${type} = "Ada"; age: number = 1 }\nconst user = new Account()\n${expression}\n`
      );
      const doc = TextDocument.create(uri, "vexa", ++version, source);
      if (version === 1) server.fakeDocuments.open(doc);
      else server.fakeDocuments.change(doc);
      return await server.fakeConnection.handlers.get("completion")!({
        textDocument, position: { line, character }
      }) as Array<{ label: string; detail?: string }>;
    }
    const builds = () => server.analysisSessions.getMetrics().asynchronousRequests;
    const all = await complete("user.^^^name");
    assert.ok(all.some(item => item.label === "age"));
    const names = all.filter(item => item.label === "name");
    assert.equal(names.length, 1);
    assert.deepEqual(await complete("user.^^^name"), all);
    assert.deepEqual(await complete("user.n^^^"), names);
    assert.deepEqual(await complete("user.Na^^^"), names);
    assert.deepEqual(await complete("user.n^^^ame"), names);
    assert.equal(builds(), 1);
    const report = await server.fakeConnection.handlers.get("diagnostics")!({ textDocument }) as { resultId: string };
    assert.equal(report.resultId, "5");
    assert.ok(builds() > 1);

    const next = await complete("user.^^^title", "title: string");
    assert.ok(next.some(item => item.label === "title"));
    assert.ok(!next.some(item => item.label === "name"));
    const before = builds();
    await complete("user.t^^^ + 1", "title: string");
    assert.equal(builds(), before + 1);
  });

  it("skips a superseded completion when the document was updated in place", async () => {
    const server = startServer(true);
    const { source, line, character } = sourceWithCursor("const point = { x: 1 }\npoint.^^^");
    const doc = openedDocument(server, source);
    const pending = server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    });
    server.fakeDocuments.change(TextDocument.update(doc, [{ text: source + "x" }], 2));
    assert.deepEqual(await pending, []);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);
  });

  it("retries member analysis after the resolver returned only a local fallback", async () => {
    let calls = 0;
    const cache = new AnalysisSessionCache(async () => {
      if (++calls === 1) throw new Error("unavailable");
      return { externalDeclarations: [] };
    });
    const server = startServer(false, undefined, cache);
    const { source, line, character } = sourceWithCursor('const user = { name: "Ada" }\nuser.^^^name');
    const doc = openedDocument(server, source);
    const complete = () => server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    });
    await complete();
    await complete();
    assert.equal(calls, 2);
  });

  it("refreshes only consumers of an edited open import, including diagnostics on close", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-live-import-"));
    const file = join(root, "api.vx");
    const original = "export class Account { name(): string { return 'Ada' } }";
    await writeFile(file, original);
    const server = await startWorkspaceBackedServer(root);
    const api = openedDocument(server, original, pathToFileURL(file).href);
    const user = openedDocument(server, 'import { Account } from "./api.vx"\nfunction show(a: Account) { return a.name() }', pathToFileURL(join(root, "user.vx")).href);
    const unrelated = openedDocument(server, "const x = 1", pathToFileURL(join(root, "other.vx")).href);
    const diagnostics = async () => {
      const report = await server.fakeConnection.handlers.get("diagnostics")!({
        textDocument: { uri: user.uri }
      }) as { items: { message: string }[] };
      return report.items.map(item => item.message);
    };
    assert.deepEqual(await diagnostics(), []);
    const cache = server.analysisSessions;
    const other = await cache.getForDocumentAsync(unrelated);
    cache.resetMetrics();
    server.fakeDocuments.change(TextDocument.update(api, [{ text: original }], 2));
    assert.deepEqual(await diagnostics(), []);
    assert.equal(cache.getMetrics().externalResolverRuns, 0);
    server.fakeDocuments.change(TextDocument.update(api, [{ text: original.replace("name", "email") }], 3));
    assert.deepEqual(await diagnostics(), ["Property 'name' does not exist on type 'Account'"]);
    assert.equal(cache.getMetrics().externalResolverRuns, 1);
    assert.equal(await cache.getForDocumentAsync(unrelated), other);
    server.fakeDocuments.close(api);
    assert.deepEqual(await diagnostics(), []);
    assert.equal(cache.getMetrics().externalResolverRuns, 2);
  });

  it("drops member completions after dependency changes and document reopen", async () => {
    const server = startServer(true);
    const { source, line, character } = sourceWithCursor('const user = { name: "Ada" }\nuser.^^^name');
    const doc = openedDocument(server, source);
    const complete = () => server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: doc.uri }, position: { line, character }
    });
    const requests = () => server.analysisSessions.getMetrics().asynchronousRequests;
    await complete();
    await complete();
    assert.equal(requests(), 1);
    const dependency = openedDocument(server, "let x = 1", "file:///workspace/other.vx");
    await complete();
    assert.equal(requests(), 2);
    server.fakeDocuments.change(TextDocument.create(dependency.uri, "vexa", 2, "let x = 2"));
    await complete();
    assert.equal(requests(), 3);
    server.fakeConnection.handlers.get("didChangeWatchedFiles")!({
      changes: [{ uri: dependency.uri, type: 2 }]
    });
    await complete();
    assert.equal(requests(), 4);
    server.fakeDocuments.close(doc);
    openedDocument(server, source);
    await complete();
    assert.equal(requests(), 5);
  });

  it("serves contextual JSX and object completions for space and comma triggers", async () => {
    const server = startServer(false);
    const declarations = [
      "interface Style { display?: string; gap?: string }",
      "function Counter({ id :: string, style :: Style }) { return null }"
    ];
    const attributeCursor = sourceWithCursor([
      ...declarations,
      "function App() {",
      "  return <Counter ^^^/>",
      "}",
      ""
    ].join("\n"));
    const attributeDocument = openedDocument(server, attributeCursor.source);
    const attributeItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: attributeDocument.uri },
      position: { line: attributeCursor.line, character: attributeCursor.character },
      context: { triggerKind: 2, triggerCharacter: " " }
    }) as Array<{ label: string }>;

    assert.equal(attributeItems.some((item) => item.label === "id"), true);
    assert.equal(attributeItems.some((item) => item.label === "style"), true);

    const styleCursor = sourceWithCursor([
      ...declarations,
      "function App() {",
      "  return <Counter style={{ display: \"flex\",^^^ }} />",
      "}",
      ""
    ].join("\n"));
    const styleDocument = openedDocument(server, styleCursor.source, "file:///workspace/style.vx");
    const styleItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: styleDocument.uri },
      position: { line: styleCursor.line, character: styleCursor.character },
      context: { triggerKind: 2, triggerCharacter: "," }
    }) as Array<{ label: string }>;

    assert.equal(styleItems.some((item) => item.label === "gap"), true);
    assert.equal(styleItems.some((item) => item.label === "display"), false);

    const continuedCursor = sourceWithCursor([
      ...declarations,
      "function App() {",
      "  return <Counter style={{ display: \"flex\", ^^^ }} />",
      "}",
      ""
    ].join("\n"));
    const continuedDocument = openedDocument(server, continuedCursor.source, "file:///workspace/continued-style.vx");
    const continuedItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: continuedDocument.uri },
      position: { line: continuedCursor.line, character: continuedCursor.character },
      context: { triggerKind: 2, triggerCharacter: " " }
    }) as Array<{ label: string }>;

    assert.equal(continuedItems.some((item) => item.label === "gap"), true);

  });

  it("serves JSX block snippets even when the unfinished marker has no AST", async () => {
    const server = startServer(false);
    const { source, line, character } = sourceWithCursor([
      "func View() {",
      "  return <div>",
      "    {#^^^",
      "  </div>",
      "}",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    const completionItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    }) as Array<{
      label: string;
      insertTextFormat?: number;
      textEdit?: { newText: string };
    }>;

    const forBlock = completionItems.find((item) => item.label === "for block");
    assert.equal(forBlock?.textEdit?.newText, "for ${1:item} of ${2:items}}\n  $0\n{/for}");
    assert.equal(forBlock?.insertTextFormat, 2);
  });

  it("serves intrinsic JSX tags through the LSP route while the opening tag is incomplete", async () => {
    const ambientDeclarations = parseSource([
      "namespace JSX {",
      "  interface IntrinsicElements {",
      "    div: any",
      "    h1: any",
      "  }",
      "}"
    ].join("\n"), { language: "typescript" }).ast!.body;
    const fakeConnection = createFakeConnection();
    const fakeDocuments = createFakeDocuments();
    const analysisSessions = new AnalysisSessionCache(async () => ({
      externalDeclarations: [],
      importedSymbols: new Map(),
      invalidImportedBindings: new Set(),
      ambientDeclarations,
      ambientDeclarationLocations: new Map(),
      ambientModuleDeclarations: new Map(),
      ambientModuleLocations: new Map()
    }));

    startLspServer({
      connection: fakeConnection.connection,
      documents: fakeDocuments.documents,
      analysisSessions,
      waitForDocumentDiagnosticIdle: async () => undefined,
      environment: {
        getSourceRoots: () => [],
        getSessionForFilePath: () => null
      }
    });

    const source = "func View() { return <di";
    const document = TextDocument.create("file:///workspace/main.vx", "vexa", 1, source);
    fakeDocuments.open(document);
    const items = await fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line: 0, character: source.length }
    }) as Array<{ label: string }>;

    assert.equal(items.some((item) => item.label === "div"), true);
    assert.equal(items.some((item) => item.label === "h1"), false);
  });

  it("serves the nearest pending JSX closing tag through the LSP route", async () => {
    const server = startServer(false);
    const source = "func View() { return <button><div></";
    const document = openedDocument(server, source);
    const items = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line: 0, character: source.length },
      context: { triggerKind: 2, triggerCharacter: "/" }
    }) as Array<{ label: string; textEdit?: { newText?: string } }>;

    assert.equal(items.find((item) => item.label === "div")?.textEdit?.newText, "div>");
  });

  it("closes JSX tags through the shared on-type formatting route", () => {
    const server = startServer(false);
    const source = "function View() { return <SignalCounter>";
    const document = openedDocument(server, source);
    const edits = server.fakeConnection.handlers.get("documentOnTypeFormatting")!({
      textDocument: { uri: document.uri },
      position: { line: 0, character: source.length },
      ch: ">"
    }) as Array<{ range: unknown; newText: string }>;

    assert.deepEqual(edits, [{
      range: {
        start: { line: 0, character: source.length },
        end: { line: 0, character: source.length }
      },
      newText: "</SignalCounter>"
    }]);
  });

  it("closes JSX tags from the editor's current text when requested by the VS Code adapter", () => {
    const server = startServer(false);
    const source = "function View() { return <div>";
    const document = openedDocument(server, "function View() { return <div");
    const edits = server.fakeConnection.handlers.get("request:vexa/onTypeFormatting")!({
      textDocument: { uri: document.uri },
      position: { line: 0, character: source.length },
      ch: ">",
      text: source
    }) as Array<{ range: unknown; newText: string }>;

    assert.deepEqual(edits, [{
      range: {
        start: { line: 0, character: source.length },
        end: { line: 0, character: source.length }
      },
      newText: "</div>"
    }]);
  });

  it("consumes an existing auto-inserted brace through the LSP completion route", async () => {
    const server = startServer(false);
    const { source, line, character } = sourceWithCursor([
      "func View({ items :: number[] }) {",
      "  return <div>",
      "    {#for^^^}",
      "  </div>",
      "}",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    const completionItems = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    }) as Array<{
      label: string;
      textEdit?: { range?: { end?: { character?: number } } };
    }>;
    const forBlock = completionItems.find((item) => item.label === "for block");

    assert.equal(forBlock?.textEdit?.range?.end?.character, character + 1);
  });

  it("reports full diagnostics for open documents", async () => {
    const server = startServer(false);
    const document = openedDocument(server, "val broken: number = \"text\"\n");

    const report = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as { kind: string; items: Array<{ message: string }> };

    assert.equal(report.kind, "full");
    assert.equal(report.items.length > 0, true);
  });

  it("coalesces in-place TextDocument updates while waiting for diagnostics", async () => {
    const waiters: Array<() => void> = [];
    const server = startServer(false, () => new Promise<void>((resolve) => waiters.push(resolve)));
    const document = openedDocument(server, "let value = 1");
    const change = (version: number) => {
      server.fakeDocuments.change(TextDocument.update(document, [{ text: `let value = ${version}` }], version));
    };
    change(2);
    const result = server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as Promise<{ resultId: string }>;
    change(3);
    waiters.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(waiters.length, 1);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);
    waiters.shift()!();
    assert.equal((await result).resultId, "3");
  });

  it("coalesces intermediate document versions into one diagnostic analysis", async () => {
    const waiters: Array<() => void> = [];
    const server = startServer(false, () => new Promise<void>((resolve) => waiters.push(resolve)));
    const uri = "file:///workspace/coalesced.vx";
    const documentV1 = openedDocument(server, "let value = 1\n", uri);
    const documentV2 = TextDocument.create(uri, "vexa", 2, "let value = 12\n");
    server.fakeDocuments.change(documentV2);

    const reportPromise = server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    }) as Promise<{ kind: string; items: unknown[]; resultId: string }>;
    await Promise.resolve();
    assert.equal(waiters.length, 1);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);

    const documentV3 = TextDocument.create(uri, "vexa", 3, "let value = 123\n");
    server.fakeDocuments.change(documentV3);
    waiters.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(waiters.length, 1);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);

    const documentV4 = TextDocument.create(uri, "vexa", 4, "let value = 1234\n");
    server.fakeDocuments.change(documentV4);
    waiters.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(waiters.length, 1);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);

    waiters.shift()!();
    const report = await reportPromise;

    assert.equal(documentV1.version, 1);
    assert.equal(report.resultId, "4");
    assert.deepEqual(report.items, []);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
      synchronousRequests: 0,
      asynchronousRequests: 1,
      sessionCacheHits: 0,
      sessionCacheMisses: 1,
      pendingSessionReuses: 0,
      externalCacheHits: 0,
      externalCacheMisses: 0,
      pendingExternalReuses: 0,
      externalResolverRuns: 0,
      sourceParses: 1,
      baseSessionBuilds: 1,
      resolvedSessionBuilds: 0
    });

    const cachedReport = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    }) as { resultId: string };
    assert.equal(cachedReport.resultId, "4");
    assert.equal(waiters.length, 0);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 1);
  });

  it("does not idle-wait for a document version whose source is unchanged", async () => {
    const waiters: Array<() => void> = [];
    const server = startServer(false, () => new Promise<void>((resolve) => waiters.push(resolve)));
    const uri = "file:///workspace/unchanged.vx";
    const source = "let value = 1\n";
    openedDocument(server, source, uri);
    server.fakeDocuments.change(TextDocument.create(uri, "vexa", 2, source));

    const report = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    }) as { resultId: string };

    assert.equal(report.resultId, "2");
    assert.equal(waiters.length, 0);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 1);
  });

  it("shares local ranges for linked editing and highlights before and after a change", async () => {
    for (const withWorkspace of [true, false]) {
      const server = startServer(withWorkspace);
      const { source, line, character } = sourceWithCursor("let value = 1\n^^^value + value");
      const { uri } = openedDocument(server, source);
      const params = { textDocument: { uri }, position: { line, character } };
      const linked = () => server.fakeConnection.handlers.get("linkedEditingRange")!(params);
      const highlights = () => server.fakeConnection.handlers.get("documentHighlight")!(params);
      server.analysisSessions.resetMetrics();
      const { ranges } = await linked() as { ranges: Range[] };
      assert.equal(ranges.length, 3);
      assert.deepEqual(await highlights(), ranges.map((range) => ({ range, kind: 3 })));
      server.fakeDocuments.change(TextDocument.create(uri, "vexa", 2, "let value = 1\nconst other = 2"));
      assert.equal(await linked(), null);
      assert.deepEqual(await highlights(), []);
      assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 0);
    }
  });

  it("serves syntax-only editor refreshes without starting semantic analysis", async () => {
    const server = startServer(false);
    const document = openedDocument(server, [
      "func greet(name: string) {",
      "  return name",
      "}",
      "greet(\"Vexa\")",
      ""
    ].join("\n"));
    server.analysisSessions.resetMetrics();

    const symbols = await server.fakeConnection.handlers.get("documentSymbol")!({
      textDocument: { uri: document.uri }
    }) as unknown[];
    const folds = await server.fakeConnection.handlers.get("foldingRanges")!({
      textDocument: { uri: document.uri }
    }) as unknown[];
    const selections = await server.fakeConnection.handlers.get("selectionRanges")!({
      textDocument: { uri: document.uri },
      positions: [{ line: 1, character: 2 }]
    }) as unknown[];
    const semantic = await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    }) as { data: number[] };
    const highlights = await server.fakeConnection.handlers.get("documentHighlight")!({
      textDocument: { uri: document.uri },
      position: { line: 1, character: 9 }
    }) as unknown[];
    const codeActions = await server.fakeConnection.handlers.get("codeAction")!({
      textDocument: { uri: document.uri },
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 13 }
      },
      context: { diagnostics: [] }
    }) as unknown[];

    assert.equal(symbols.length > 0, true);
    assert.equal(folds.length > 0, true);
    assert.equal(selections.length, 1);
    assert.equal(semantic.data.length > 0, true);
    assert.equal(highlights.length > 0, true);
    assert.deepEqual(codeActions, []);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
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
    });
  });

  it("returns an immediately applicable member keyword quick fix on the first request", async () => {
    const server = startServer(false);
    const uri = "file:///workspace/member-keyword.vx";
    openedDocument(server, [
      "class Demo {",
      "  save(): void {}",
      "}",
      ""
    ].join("\n"), uri);
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri }
    });

    const actions = await server.fakeConnection.handlers.get("codeAction")!({
      textDocument: { uri },
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 6 }
      },
      context: { diagnostics: [] }
    }) as Array<{
      title: string;
      edit?: { changes?: Record<string, Array<{ newText: string }>> };
    }>;
    const addFunc = actions.find((action) => action.title === "Add 'func' keyword");

    assert.equal(addFunc?.edit?.changes?.[uri]?.[0]?.newText, "func save");
  });

  it("returns overriding destinations for definition on a base method", async () => {
    const server = startServer(false);
    const marked = sourceWithCursor([
      "class Base {",
      "  ru^^^n(): void {}",
      "}",
      "class First extends Base {",
      "  override run(): void {}",
      "}",
      "class Second extends Base {",
      "  override run(): void {}",
      "}",
      ""
    ].join("\n"));
    const document = openedDocument(server, marked.source);
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    const locations = await server.fakeConnection.handlers.get("definition")!({
      textDocument: { uri: document.uri },
      position: { line: marked.line, character: marked.character }
    }) as Array<{ range: { start: { line: number } } }>;

    assert.deepEqual(locations.map((location) => location.range.start.line), [4, 7]);
  });

  it("logs the compiler version when the LSP client finishes initialization", () => {
    const server = startServer(false);

    server.fakeConnection.handlers.get("initialized")!({});

    assert.equal(
      server.fakeConnection.infoMessages.some((message) => message.includes(COMPILER_VERSION)),
      true
    );
  });

  it("does not log operation timings by default", async () => {
    const server = startServer(false);
    const { source, line, character } = sourceWithCursor([
      "function add(a: number, b: number): number {",
      "  return a + b",
      "}",
      "val total = ad^^^d(1, 2)",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    });

    assert.equal(
      server.fakeConnection.infoMessages.some((message) =>
        /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
      ),
      false
    );
  });

  it("logs operation timings in the LSP output channel when enabled", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const { source, line, character } = sourceWithCursor([
      "function add(a: number, b: number): number {",
      "  return a + b",
      "}",
      "val total = ad^^^d(1, 2)",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    });

    assert.equal(
      server.fakeConnection.infoMessages.some((message) =>
        /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
      ),
      true
    );
    assert.equal(
      server.fakeConnection.infoMessages.some((message) => message.includes(" elapsed ")),
      false
    );
  });

  it("skips completion analysis for a document version superseded by the next keystroke", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const uri = "file:///workspace/main.vx";
    const prefix = "declare function line(): unknown\nconst trend = line()\n  ";
    const intermediate = TextDocument.create(uri, "vexa", 2, `${prefix}.`);
    server.fakeDocuments.open(TextDocument.create(uri, "vexa", 1, prefix));
    server.fakeDocuments.change(intermediate);
    server.analysisSessions.resetMetrics();

    const supersededCompletion = server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri },
      position: intermediate.positionAt(intermediate.getText().length),
      context: { triggerKind: 2, triggerCharacter: "." }
    }) as Promise<Array<{ label: string }>>;

    const current = TextDocument.create(uri, "vexa", 3, `${prefix}.x`);
    server.fakeDocuments.change(current);
    const currentCompletion = server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri },
      position: current.positionAt(current.getText().length),
      context: { triggerKind: 1 }
    }) as Promise<Array<{ label: string }>>;

    const [supersededItems, currentItems] = await Promise.all([
      supersededCompletion,
      currentCompletion
    ]);

    assert.deepEqual(supersededItems, []);
    assert.equal(Array.isArray(currentItems), true);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
      synchronousRequests: 0,
      asynchronousRequests: 1,
      sessionCacheHits: 0,
      sessionCacheMisses: 1,
      pendingSessionReuses: 0,
      externalCacheHits: 0,
      externalCacheMisses: 0,
      pendingExternalReuses: 0,
      externalResolverRuns: 0,
      sourceParses: 1,
      baseSessionBuilds: 1,
      resolvedSessionBuilds: 0
    });
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message === "[Timing] textDocument/completion work requestedVersion=2 currentVersion=3 staleVersionSkips=1 analysisSessionRequests=0"
    ), true);
  });

  it("serves matching in-scope identifier completions through the canonical session", async () => {
    const server = startServer(false);
    const marked = sourceWithCursor([
      "func delay(ms: number) {}",
      "d^^^"
    ].join("\n"));
    const document = openedDocument(server, marked.source);
    server.analysisSessions.resetMetrics();

    const items = await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line: marked.line, character: marked.character },
      context: { triggerKind: 1 }
    }) as Array<{ label: string; detail?: string }>;

    assert.equal(items.some((item) => item.label === "delay" && item.detail?.startsWith("In-scope function")), true);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
      synchronousRequests: 0,
      asynchronousRequests: 1,
      sessionCacheHits: 0,
      sessionCacheMisses: 1,
      pendingSessionReuses: 0,
      externalCacheHits: 0,
      externalCacheMisses: 0,
      pendingExternalReuses: 0,
      externalResolverRuns: 0,
      sourceParses: 1,
      baseSessionBuilds: 1,
      resolvedSessionBuilds: 0
    });
  });

  it("skips signature-help analysis for a document version superseded by the next keystroke", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const uri = "file:///workspace/main.vx";
    const prefix = "func greet(name: string) => name\n";
    const intermediate = TextDocument.create(uri, "vexa", 2, `${prefix}greet(`);
    server.fakeDocuments.open(TextDocument.create(uri, "vexa", 1, prefix));
    server.fakeDocuments.change(intermediate);
    server.analysisSessions.resetMetrics();

    const supersededSignatureHelp = server.fakeConnection.handlers.get("signatureHelp")!({
      textDocument: { uri },
      position: intermediate.positionAt(intermediate.getText().length)
    }) as Promise<unknown>;

    const current = TextDocument.create(uri, "vexa", 3, `${prefix}greet("Vexa")`);
    server.fakeDocuments.change(current);

    assert.equal(await supersededSignatureHelp, null);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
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
    });
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message === "[Timing] textDocument/signatureHelp work requestedVersion=2 currentVersion=3 staleVersionSkips=1 analysisSessionRequests=0"
    ), true);
  });

  it("skips semantic analysis inside a trailing callback body", async () => {
    const server = startServer(false);
    const marked = sourceWithCursor([
      "declare function route(path: string, handler: () => void): void",
      "func delay(ms: number) {}",
      "route(\"/users\") async {",
      "  await delay(1000)",
      "  del^^^",
      "}"
    ].join("\n"));
    const document = openedDocument(server, marked.source);
    server.analysisSessions.resetMetrics();

    const signatureHelp = await server.fakeConnection.handlers.get("signatureHelp")!({
      textDocument: { uri: document.uri },
      position: { line: marked.line, character: marked.character }
    });

    assert.equal(signatureHelp, null);
    assert.deepEqual(server.analysisSessions.getMetrics(), {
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
    });
  });

  it("serves signature help for the current document through the asynchronous session path", async () => {
    const server = startServer(false);
    const marked = sourceWithCursor([
      "func greet(name: string) => name",
      "greet(^^^)"
    ].join("\n"));
    const document = openedDocument(server, marked.source);
    server.analysisSessions.resetMetrics();

    const signatureHelp = await server.fakeConnection.handlers.get("signatureHelp")!({
      textDocument: { uri: document.uri },
      position: { line: marked.line, character: marked.character }
    }) as { signatures: Array<{ label: string }> } | null;

    assert.equal(signatureHelp?.signatures[0]?.label, "greet(name: string): string");
    assert.equal(server.analysisSessions.getMetrics().synchronousRequests, 0);
    assert.equal(server.analysisSessions.getMetrics().asynchronousRequests, 1);
  });

  it("logs timing phases and cache states for expensive requests when enabled", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: {
        enableLspTimings: true,
        enableLspTimingCacheEvents: true
      }
    });
    const document = openedDocument(server, [
      "declare class Graphics {",
      "  /** @deprecated since 8.0.0 Use fill instead */",
      "  beginFill(color: number): Graphics",
      "  fill(color: number): Graphics",
      "}",
      "val badge = Graphics()",
      "badge.beginFill(1)",
      ""
    ].join("\n"));

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.startsWith("[Timing] textDocument/diagnostic cache miss v1")
    ), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.startsWith("[Timing] textDocument/diagnostic cache hit v1")
    ), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] textDocument\/diagnostic::analysisSession self \d+(?:\.\d+)?ms$/.test(message)
    ), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] textDocument\/semanticTokens\/full::buildTokens self \d+(?:\.\d+)?ms$/.test(message)
    ), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] textDocument\/semanticTokens\/full::deprecatedSemanticTokenModifiers self \d+(?:\.\d+)?ms$/.test(message)
    ), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] deprecatedSemanticTokenModifiers work members=\d+ candidates=\d+ resolutions=\d+ resolutionCacheHits=\d+ declarationNodes=\d+ declarationRootCacheHits=\d+$/.test(message)
    ), true);
  });

  it("bounds workspace member diagnostics for an incomplete member chain after an edit", async () => {
    const server = startServer(true);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const source = [
      "declare interface Line {",
      "  x(accessor: (value: number) => number): Line",
      "}",
      "declare function line(): Line",
      "const trend = line()",
      "  .x((value) => value)",
      ""
    ].join("\n");
    const document = openedDocument(server, source);

    await server.fakeConnection.handlers.get("workspaceDiagnostics")!({});
    resetCrossFileMemberDiagnosticWorkMetrics();
    const editedDocument = TextDocument.create(
      document.uri,
      "vexa",
      2,
      source.replace("  .x((value)", "  .x\n  .x((value)")
    );
    server.fakeDocuments.change(editedDocument);
    await server.fakeConnection.handlers.get("workspaceDiagnostics")!({});
    const editWork = getCrossFileMemberDiagnosticWorkMetrics();

    assert.equal(editWork.collections, 1);
    assert.equal(editWork.memberExpressionsVisited, 2);
    assert.equal(editWork.analyzedMemberSkips, 1);
    assert.equal(editWork.unsupportedReceiverSkips, 1);
    assert.equal(editWork.objectTypeResolutions, 0);
    assert.equal(editWork.classResolutions, 0);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] workspaceMemberDiagnostics work members=2 analysisSkips=1 unsupportedReceiverSkips=1 unknownReceiverSkips=0 unsupportedReceiverChainSkips=0 objectTypes=0 unresolvedObjectTypeSkips=0 classes=0 membersResolved=0 extensions=0 diagnostics=0$/.test(message)
    ), true);
  });

  it("marks deprecated members in semantic tokens through the LSP route", async () => {
    const server = startServer(false);
    const document = openedDocument(server, [
      "declare class Graphics {",
      "  /** @deprecated since 8.0.0 Use fill instead */",
      "  beginFill(color: number): Graphics",
      "  fill(color: number): Graphics",
      "}",
      "val badge = Graphics()",
      "badge.beginFill(1)",
      ""
    ].join("\n"));

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    const semantic = await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    }) as { data: number[] };
    const deprecatedBit = 1 << VEXA_SEMANTIC_TOKENS_LEGEND.tokenModifiers.indexOf("deprecated");
    const beginFillToken = decodeSemanticTokenModifierBits(semantic.data).find((token) =>
      token.line === 6 && token.character === 6 && token.length === "beginFill".length
    );

    assert.equal((beginFillToken?.modifierBits ?? 0) & deprecatedBit, deprecatedBit);
  });

  it("bounds deprecated-member work after an ordinary document edit", async () => {
    const server = startServer(false);
    const source = [
      "declare class Chart {",
      "  attr(name: string, value: string): Chart",
      "}",
      "val chart = Chart()",
      "chart.attr(\"role\", \"img\")",
      ""
    ].join("\n");
    const document = openedDocument(server, source);

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    resetDeprecatedSemanticTokenWorkMetrics();
    await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    });

    resetDeprecatedSemanticTokenWorkMetrics();
    const editedDocument = TextDocument.create(document.uri, "vexa", 2, source.replace("img", "figure"));
    server.fakeDocuments.change(editedDocument);
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    });
    const editWork = getDeprecatedSemanticTokenWorkMetrics();

    assert.equal(editWork.collections, 1);
    assert.equal(editWork.memberExpressionsVisited, 1);
    assert.equal(editWork.candidateMemberExpressions, 0);
    assert.equal(editWork.uniqueMemberResolutions, 0);
    assert.equal(editWork.candidateIndexRootCacheHits >= 1, true);
  });

  it("derives semantic token ranges from the cached full result for the same document version", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: {
        enableLspTimings: true,
        enableLspTimingCacheEvents: true
      }
    });
    const document = openedDocument(server, [
      "val answer = 42",
      "val total = answer + 1",
      ""
    ].join("\n"));

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    const full = await server.fakeConnection.handlers.get("semanticTokens")!({
      textDocument: { uri: document.uri }
    }) as { data: number[] };
    const range = {
      start: { line: 1, character: 0 },
      end: { line: 2, character: 0 }
    };
    const ranged = await server.fakeConnection.handlers.get("semanticTokensRange")!({
      textDocument: { uri: document.uri },
      range
    }) as { data: number[] };

    assert.equal(full.data.length > ranged.data.length, true);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] textDocument\/semanticTokens\/range::analysisSession self \d+(?:\.\d+)?ms$/.test(message)
    ), false);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.startsWith("[Timing] textDocument/semanticTokens/range cache hit v1")
    ), true);
  });

  it("keeps cache hit/miss logs disabled when only timings are enabled", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const document = openedDocument(server, "val answer = 42\n");

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.includes("cache miss")
    ), false);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.includes("cache hit")
    ), false);
    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      /^\[Timing\] textDocument\/diagnostic self \d+(?:\.\d+)?ms$/.test(message)
    ), true);
  });

  it("reuses cached workspace diagnostics between repeated pulls for the same document version", async () => {
    const server = startServer(true);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: { enableLspTimings: true }
    });
    const document = openedDocument(server, "val answer = 42\n");

    await server.fakeConnection.handlers.get("workspaceDiagnostics")!({});
    const afterFirstPull = server.fakeConnection.infoMessages.filter((message) =>
      message.startsWith("[Timing] workspace/diagnostic self ")
    ).length;

    await server.fakeConnection.handlers.get("workspaceDiagnostics")!({});
    const afterSecondPull = server.fakeConnection.infoMessages.filter((message) =>
      message.startsWith("[Timing] workspace/diagnostic self ")
    ).length;

    assert.equal(afterFirstPull, 1);
    assert.equal(afterSecondPull, 1);
    assert.equal(document.version, 1);
  });

  it("awaits async analysis-session resolution before returning pull diagnostics", async () => {
    const fakeConnection = createFakeConnection();
    const fakeDocuments = createFakeDocuments();
    const badSession = createAnalysisSession("val broken: number = \"text\"\n");
    const goodSession = createAnalysisSession("val fixed: number = 10\n");
    const emptyMetrics = {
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
    const analysisSessions = {
      invalidateImporters: () => [],
      pendingImports: () => undefined,
      getForDocument: () => badSession,
      getForDocumentAsync: async () => goodSession,
      getMetrics: () => emptyMetrics,
      setProfileObserver: () => undefined,
      setSessionUpdatedObserver: () => undefined,
      delete: () => undefined,
      clear: () => undefined
    } as unknown as AnalysisSessionCache;
    const environment: LspServerEnvironment = {
      getSourceRoots: () => [],
      getSessionForFilePath: () => null
    };

    startLspServer({
      connection: fakeConnection.connection,
      documents: fakeDocuments.documents,
      analysisSessions,
      waitForDocumentDiagnosticIdle: async () => undefined,
      environment
    });

    const document = TextDocument.create(
      "file:///workspace/main.vx",
      "vexa",
      1,
      "val fixed: number = 10\n"
    );
    fakeDocuments.open(document);

    const diagnosticsPromise = fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as Promise<{ kind: string; items: Array<{ message: string }> }>;

    const report = await diagnosticsPromise;

    assert.equal(report.kind, "full");
    assert.deepEqual(report.items, []);
  });

  it("notifies the environment about document lifecycle changes", () => {
    const server = startServer(true);
    const document = openedDocument(server, "val answer = 42\n");
    const refreshesAfterOpen = server.fakeConnection.diagnosticsRefreshes();

    server.fakeDocuments.close(document);

    assert.deepEqual(server.environmentEvents, [
      `open-or-change:${document.uri}`,
      `close:${document.uri}`
    ]);
    assert.equal(refreshesAfterOpen >= 1, true);
    assert.equal(server.fakeConnection.diagnosticsRefreshes() > refreshesAfterOpen, true);
  });

  it("rejects empty installation targets before calling the workspace installer", async () => {
    const server = startServer(true);
    for (const target of [{ packageRoot: "", packageName: "three" }, { packageRoot: "/workspace", packageName: "" }]) {
      await assert.rejects(async () => {
        await server.fakeConnection.handlers.get("executeCommand")!({
          command: "vexa.installDependencies", arguments: [target]
        });
      }, /Invalid dependency installation target/);
    }
    assert.deepEqual(server.environmentEvents, []);
  });

  it("refreshes diagnostics through the workspace execute command and watched files", async () => {
    const server = startServer(true);
    const before = server.fakeConnection.diagnosticsRefreshes();

    await server.fakeConnection.handlers.get("executeCommand")!({ command: "vexa.refreshDiagnostics" });
    assert.equal(server.fakeConnection.diagnosticsRefreshes(), before + 1);

    await server.fakeConnection.handlers.get("executeCommand")!({
      command: "vexa.installDependencies",
      arguments: [{ packageRoot: "/workspace", packageName: "three" }]
    });
    assert.deepEqual(server.environmentEvents, ["install:three:/workspace"]);
    assert.equal(server.fakeConnection.diagnosticsRefreshes(), before + 2);

    server.fakeConnection.handlers.get("didChangeWatchedFiles")!({
      changes: [{ uri: "file:///workspace/util.vx" }, { uri: "untitled:not-a-file" }]
    });
    assert.deepEqual(server.environmentEvents, ["install:three:/workspace", "watched:/workspace/util.vx"]);
    assert.equal(server.fakeConnection.diagnosticsRefreshes(), before + 3);
  });

  it("re-resolves a missing package after an external npm install and refresh command", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "vexa-lsp-npm-refresh-"));
    const mainPath = join(workspaceRoot, "main.vx");
    const source = "import { Scene } from \"three\"\nval scene = new Scene()\n";
    await writeFile(mainPath, source, "utf8");
    await writeFile(join(workspaceRoot, "package.json"), JSON.stringify({
      dependencies: { three: "^0.180.0" }
    }), "utf8");

    const server = await startWorkspaceBackedServer(workspaceRoot);
    const document = TextDocument.create(pathToFileURL(mainPath).href, "vexa", 1, source);
    server.fakeDocuments.open(document);
    const initialReport = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as { items: Array<{ message: string; range: { start: { line: number; character: number }; end: { line: number; character: number } }; code?: string }> };
    const missingModuleDiagnostic = initialReport.items.find((item) => item.message === "Cannot find module 'three'");
    assert.ok(missingModuleDiagnostic);

    const actions = await server.fakeConnection.handlers.get("codeAction")!({
      textDocument: { uri: document.uri },
      range: missingModuleDiagnostic.range,
      context: { diagnostics: [missingModuleDiagnostic] }
    }) as Array<{ title: string; command?: { command: string; arguments?: unknown[] } }>;
    assert.deepEqual(
      actions.find((action) => action.title === "Run 'npm install' for 'three'")?.command,
      {
        title: "Run 'npm install' for 'three'",
        command: "vexa.installDependencies",
        arguments: [{ packageRoot: workspaceRoot, packageName: "three" }]
      }
    );

    const packageRoot = join(workspaceRoot, "node_modules", "three");
    await mkdir(packageRoot, { recursive: true });
    await writeFile(join(packageRoot, "package.json"), JSON.stringify({ types: "index.d.ts" }), "utf8");
    await writeFile(join(packageRoot, "index.d.ts"), "export declare class Scene {}\n", "utf8");

    await server.fakeConnection.handlers.get("executeCommand")!({ command: "vexa.refreshDiagnostics" });
    const refreshedReport = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as { items: Array<{ message: string }> };
    assert.equal(refreshedReport.items.some((item) => item.message === "Cannot find module 'three'"), false);
  });

  it("clears analysis sessions when watched workspace files change", () => {
    const fakeConnection = createFakeConnection();
    const fakeDocuments = createFakeDocuments();
    let clears = 0;
    const analysisSessions = {
      clear: () => {
        clears += 1;
      },
      delete: () => undefined,
      getMetrics: () => ({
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
      }),
      setProfileObserver: () => undefined,
      setSessionUpdatedObserver: () => undefined,
      getForDocument: () => createAnalysisSession(""),
      getForDocumentAsync: async () => createAnalysisSession("")
    } as unknown as AnalysisSessionCache;

    startLspServer({
      connection: fakeConnection.connection,
      documents: fakeDocuments.documents,
      analysisSessions,
      waitForDocumentDiagnosticIdle: async () => undefined,
      environment: {
        getSourceRoots: () => [],
        getSessionForFilePath: () => null,
        workspace: {
          refreshDiagnosticsCommand: "vexa.refreshDiagnostics",
          onWatchedFileChanged: () => undefined
        }
      }
    });

    fakeConnection.handlers.get("didChangeWatchedFiles")!({
      changes: [{ uri: "file:///workspace/dependency.vx" }]
    });

    assert.equal(clears, 1);
  });

  it("invalidates cross-file diagnostics after watched dependency edits without reopening the document", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "vexa-lsp-workspace-"));
    const depPath = join(workspaceRoot, "dep.vx");
    const mainPath = join(workspaceRoot, "main.vx");
    await mkdir(workspaceRoot, { recursive: true });
    await writeFile(depPath, "export function takesValue(value: number) {}\n", "utf8");
    await writeFile(mainPath, "import { takesValue } from \"./dep\"\ntakesValue(1)\n", "utf8");

    const server = await startWorkspaceBackedServer(workspaceRoot);
    const mainUri = pathToFileURL(mainPath).href;
    const initialSource = "import { takesValue } from \"./dep\"\ntakesValue(1)\n";
    const document = TextDocument.create(mainUri, "vexa", 1, initialSource);
    server.fakeDocuments.open(document);

    const initialReport = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as { kind: string; items: Array<{ message: string }> };
    assert.equal(initialReport.kind, "full");
    assert.deepEqual(initialReport.items, []);

    await writeFile(depPath, "export function takesValue(value: string) {}\n", "utf8");
    server.fakeConnection.handlers.get("didChangeWatchedFiles")!({
      changes: [{ uri: pathToFileURL(depPath).href }]
    });

    const updatedReport = await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    }) as { kind: string; items: Array<{ message: string }> };
    assert.equal(updatedReport.kind, "full");
    assert.equal(
      updatedReport.items.some((item) =>
        item.message.includes("string")
        && (item.message.includes("not assignable") || item.message.includes("expected"))
      ),
      true
    );
  });

  it("resolves hints as the first request after opening and editing a document", async () => {
    for (const withWorkspace of [true, false]) {
      const server = startServer(withWorkspace);
      server.fakeConnection.handlers.get("initialize")!({ capabilities: {} });
      const doc = openedDocument(server, 'const value = 42');
      const request = () => server.fakeConnection.handlers.get("inlayHint")!({
        textDocument: { uri: doc.uri },
        range: { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } }
      });
      const first = await request();
      assert.deepEqual(first, [{ position: { line: 0, character: 11 }, kind: 1, label: ": number" }]);
      assert.deepEqual(await request(), first);
      server.fakeDocuments.change(TextDocument.create(doc.uri, "vexa", 2, await readParitySource("inlay-hints/exported.input")));
      assert.deepEqual(await request(), [
        { position: { line: 2, character: 7 }, kind: 1, label: ": number" },
        { position: { line: 3, character: 15 }, kind: 1, label: ": number" },
        { position: { line: 4, character: 22 }, kind: 2, label: "value: " }
      ]);
    }
  });

  it("ignores an older configuration reply after a newer one has applied", async () => {
    for (const withWorkspace of [true, false]) {
      const { fakeConnection } = startServer(withWorkspace);
      const change = fakeConnection.handlers.get("didChangeConfiguration")!;
      let finish: ((settings: unknown) => void) | undefined;
      fakeConnection.setConfiguration(new Promise((resolve) => { finish = resolve; }));
      const older = change({});
      fakeConnection.setConfiguration({
        inlayHints: { types: true, parameters: true },
        referenceCodeLens: { enabled: true }
      });
      await change({});
      finish!({ inlayHints: { types: false, parameters: false }, referenceCodeLens: { enabled: false } });
      await older;
      assert.equal(fakeConnection.inlayHintRefreshes(), 1);
      assert.deepEqual(fakeConnection.sentRequests, ["workspace/codeLens/refresh"]);
    }
  });

  it("applies inlay hint and code lens configuration changes on both transports", async () => {
    for (const withWorkspace of [true, false]) {
      const server = startServer(withWorkspace);
      server.fakeConnection.setConfiguration({
        inlayHints: { parameters: true, types: true },
        referenceCodeLens: { enabled: true },
        lsp: { timings: { enabled: true, cacheEvents: { enabled: true } } }
      });

      await server.fakeConnection.handlers.get("didChangeConfiguration")!({});

      assert.equal(server.fakeConnection.inlayHintRefreshes(), 1);
      assert.deepEqual(server.fakeConnection.sentRequests, ["workspace/codeLens/refresh"]);
    }
  });

  it("toggles timing logs when the configuration changes", async () => {
    const server = startServer(false);
    const { source, line, character } = sourceWithCursor([
      "function add(a: number, b: number): number {",
      "  return a + b",
      "}",
      "val total = ad^^^d(1, 2)",
      ""
    ].join("\n"));
    const document = openedDocument(server, source);

    await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    });
    assert.equal(server.fakeConnection.infoMessages.some((message) => message.includes("[Timing]")), false);

    server.fakeConnection.setConfiguration({ lsp: { timings: { enabled: true } } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    assert.equal(server.fakeConnection.infoMessages.some((message) => message.startsWith("[Timing] workspace/didChangeConfiguration self ")), false);

    const enabledCount = server.fakeConnection.infoMessages.filter((message) =>
      /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
    ).length;
    await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    });
    assert.equal(
      server.fakeConnection.infoMessages.filter((message) =>
        /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
      ).length > enabledCount,
      true
    );

    server.fakeConnection.setConfiguration({ lsp: { timings: { enabled: false } } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    const disabledCount = server.fakeConnection.infoMessages.filter((message) =>
      /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
    ).length;
    await server.fakeConnection.handlers.get("completion")!({
      textDocument: { uri: document.uri },
      position: { line, character }
    });
    assert.equal(
      server.fakeConnection.infoMessages.filter((message) =>
        /^\[Timing\] textDocument\/completion self \d+(?:\.\d+)?ms$/.test(message)
      ).length,
      disabledCount
    );
  });

  it("toggles cache hit/miss logs independently from timing durations", async () => {
    const server = startServer(false);
    server.fakeConnection.setConfiguration({ lsp: { timings: { enabled: true } } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    const document = openedDocument(server, "val answer = 42\n");

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    assert.equal(server.fakeConnection.infoMessages.some((message) => message.includes("cache hit")), false);

    server.fakeConnection.setConfiguration({ lsp: { timings: { enabled: true, cacheEvents: { enabled: true } } } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    await server.fakeDocuments.change(TextDocument.create(document.uri, "vexa", 2, "val answer = 43\n"));
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });
    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    assert.equal(server.fakeConnection.infoMessages.some((message) => message.includes("cache miss")), true);
    assert.equal(server.fakeConnection.infoMessages.some((message) => message.includes("cache hit")), true);
  });

  it("refreshes inlay hints independently when only one sub-setting changes", async () => {
    const server = startServer(false);

    server.fakeConnection.setConfiguration({ inlayHints: { parameters: false, types: true } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    assert.equal(server.fakeConnection.inlayHintRefreshes(), 1);

    server.fakeConnection.setConfiguration({ inlayHints: { parameters: true, types: false } });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    assert.equal(server.fakeConnection.inlayHintRefreshes(), 2);

    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    assert.equal(server.fakeConnection.inlayHintRefreshes(), 2, "no refresh when config is unchanged");
  });

  it("preserves diagnostic caches across configuration changes that only affect editor features", async () => {
    const server = startServer(false);
    server.fakeConnection.handlers.get("initialize")!({
      initializationOptions: {
        enableLspTimings: true,
        enableLspTimingCacheEvents: true
      }
    });
    const document = openedDocument(server, "val answer = 42\n");

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    const refreshesBeforeConfig = server.fakeConnection.diagnosticsRefreshes();
    server.fakeConnection.setConfiguration({
      inlayHints: { parameters: false, types: true },
      referenceCodeLens: { enabled: true },
      lsp: { timings: { enabled: true, cacheEvents: { enabled: true } } }
    });
    await server.fakeConnection.handlers.get("didChangeConfiguration")!({});
    assert.equal(server.fakeConnection.diagnosticsRefreshes(), refreshesBeforeConfig);

    await server.fakeConnection.handlers.get("diagnostics")!({
      textDocument: { uri: document.uri }
    });

    assert.equal(server.fakeConnection.infoMessages.some((message) =>
      message.startsWith("[Timing] textDocument/diagnostic cache hit v1")
    ), true);
  });

  it("derives candidate characters consistently", () => {
    assert.deepEqual(candidateCharacters(0), [0, 1]);
    assert.deepEqual(candidateCharacters(3), [3, 2, 4]);
  });
});
