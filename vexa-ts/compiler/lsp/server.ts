/**
 * Node.js (stdio) LSP server entry point.
 *
 * All request handlers live in the shared `serverCore.ts`; this module only
 * wires the stdio transport and the workspace-aware environment: source roots
 * from the initialize params, the project index that mirrors open documents,
 * DOM ambient declarations from the project configuration, and watched-file
 * invalidation.
 */
import {
  createConnection,
  ProposedFeatures,
  TextDocuments,
  type Connection,
  type InitializeParams
} from "vscode-languageserver/node.js";
import { TextDocument as LspTextDocument, type TextDocument } from "vscode-languageserver-textdocument";
import { type AnalysisSession, AnalysisSessionCache, createAnalysisSession, type ResolvedExternals } from "../editor/analysisSession";
import { collectAllImportedDeclarations, preparePackageImport } from "../editor/importedDeclarations";
import { loadGlobalSymbolDeclarationFiles } from "compiler/modulegraph/moduleGraph";
import { ensureDomProgram, getDomDeclarationFilePath } from "compiler/runtime/domDeclarations";
import { loadProject, type VexaProject } from "compiler/project/project";
import { DEFAULT_CANONICAL_SYNTAX } from "compiler/project/canonicalSyntax";
import { loadAmbientTypesForProject, type AmbientModuleLocation } from "../editor/ambientTypesLoader";
import type { Statement } from "compiler/syntax/ast";
import { getProjectIndex, type ProjectIndex } from "../editor/projectAnalysis";
import { pathToUri, uriToFilePath } from "../editor/importFixes";
import { startLspServer } from "./serverCore";
import type { LspServerEnvironment } from "./serverCore";
import { recoverSourceForJsxTagCompletion } from "../editor/jsxOpening";
import { relative, resolve as resolvePath } from "compiler/utils/path";
import { fileWriteData, setVfs, vfs, Vfs, type VfsDirEntry, type VfsStat } from "compiler/vfs";
import { packageJsonDeclaresDependency, type DependencyInstallTarget } from "../editor/installDependencyFixes";

interface NodeDirentLike {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

interface NodeServerFsPromises {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string, options: { withFileTypes: true }): Promise<NodeDirentLike[]>;
  stat(path: string): Promise<{ mtimeMs: number; isFile(): boolean; isDirectory(): boolean }>;
  writeFile(path: string, content: string | NodeJS.ArrayBufferView): Promise<void>;
  unlink(path: string): Promise<void>;
}

interface NodeReadableLike {
  setEncoding(encoding: "utf8"): void;
  on(event: "data", listener: (chunk: string) => void): void;
}

interface NodeChildProcessLike {
  stdout: NodeReadableLike;
  stderr: NodeReadableLike;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "close", listener: (code: number | null) => void): void;
}

interface NodeChildProcessModuleLike {
  spawn(command: string, args: string[], options: {
    cwd: string;
    shell: boolean;
    stdio: ["ignore", "pipe", "pipe"];
  }): NodeChildProcessLike;
}

class NodeServerVfs extends Vfs {
  private readonly fsPromises: NodeServerFsPromises;

  constructor() {
    super();
    const builtinLoader = process.getBuiltinModule;
    if (typeof builtinLoader !== "function") {
      throw new Error("Node builtins are unavailable in this runtime");
    }

    const builtin = builtinLoader("node:fs/promises");
    if (!builtin || typeof builtin !== "object") {
      throw new Error("node:fs/promises is unavailable in this runtime");
    }

    this.fsPromises = builtin as NodeServerFsPromises;
  }

  override async readFile(path: string): Promise<string> {
    return await this.fsPromises.readFile(path, "utf8");
  }

  override async writeFile(path: string, content: string | ArrayBufferView): Promise<void> {
    await this.fsPromises.writeFile(path, fileWriteData(content));
  }

  override async unlink(path: string): Promise<void> {
    await this.fsPromises.unlink(path);
  }

  override async stat(path: string): Promise<VfsStat> {
    try {
      const stats = await this.fsPromises.stat(path);
      return {
        mtimeMs: stats.mtimeMs,
        isFile: stats.isFile(),
        isDirectory: stats.isDirectory()
      };
    } catch {
      throw new Error(`File '${path}' doesn't exists`);
    }
  }

  override async readDir(path: string): Promise<VfsDirEntry[]> {
    try {
      const entries = await this.fsPromises.readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isFile: entry.isFile(),
        isDirectory: entry.isDirectory()
      }));
    } catch {
      throw new Error(`File '${path} doesn't exists`);
    }
  }
}

setVfs(new NodeServerVfs());

const connection: Connection = createConnection(ProposedFeatures.all, process.stdin, process.stdout);
const documents = new TextDocuments(LspTextDocument);
let sourceRoots: string[] = [];
const projectByUri = new Map<string, VexaProject>();
const workspaceIndexes = new Set<ProjectIndex>();
let watchingFiles = false;
let projectIndex: ProjectIndex = getProjectIndex([]);
const REFRESH_DIAGNOSTICS_COMMAND = "vexa.refreshDiagnostics";
const INSTALL_DEPENDENCIES_COMMAND = "vexa.installDependencies";

function resolveSourceRoots(params: InitializeParams): string[] {
  const roots: string[] = [];
  for (const folder of params.workspaceFolders ?? []) {
    const path = uriToFilePath(folder.uri);
    if (path) {
      roots.push(path);
    }
  }

  if (roots.length === 0) {
    const rootUri = params.rootUri ?? undefined;
    const rootPath = rootUri ? uriToFilePath(rootUri) : params.rootPath ?? undefined;
    if (rootPath) {
      roots.push(rootPath);
    }
  }

  return roots;
}

async function runNpmInstall(packageRoot: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const builtinLoader = process.getBuiltinModule;
  const childProcess = typeof builtinLoader === "function"
    ? builtinLoader("node:child_process") as NodeChildProcessModuleLike | undefined
    : undefined;
  if (!childProcess || typeof childProcess.spawn !== "function") {
    throw new Error("node:child_process is unavailable in this runtime");
  }
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  return await new Promise((resolvePromise, reject) => {
    const child = childProcess.spawn(npmCommand, ["install"], {
      cwd: packageRoot,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

async function installDependencies(target: DependencyInstallTarget): Promise<void> {
  const packageRoot = resolvePath(target.packageRoot);
  const belongsToWorkspace = sourceRoots.some((root) => {
    const relativePath = relative(resolvePath(root), packageRoot);
    return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith("../"));
  });
  if (!belongsToWorkspace) {
    throw new Error(`Refusing to install dependencies outside the workspace: ${packageRoot}`);
  }

  let packageJson: unknown;
  try {
    packageJson = JSON.parse(await vfs().readFile(resolvePath(packageRoot, "package.json"))) as unknown;
  } catch {
    throw new Error(`Cannot read package.json in '${packageRoot}'`);
  }
  if (!packageJsonDeclaresDependency(packageJson, target.packageName)) {
    throw new Error(`Dependency '${target.packageName}' is not declared in '${packageRoot}/package.json'`);
  }

  connection.console.info(`Running npm install in ${packageRoot}`);
  const result = await runNpmInstall(packageRoot);
  if (result.stdout.trim().length > 0) {
    connection.console.info(result.stdout.trim());
  }
  if (result.stderr.trim().length > 0) {
    connection.console.info(result.stderr.trim());
  }
  if (result.code !== 0) {
    throw new Error(`npm install failed with exit code ${result.code ?? "unknown"}`);
  }
}

async function getSessionForFilePathFromOpenDocuments(filePath: string, requiredName?: string) {
  return projectIndex.getSessionForFilePath(resolvePath(filePath), requiredName);
}

const analysisSessions = new AnalysisSessionCache(async (document, baseSession, progress): Promise<ResolvedExternals> => {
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

  // Load ambient types from tsconfig compilerOptions.types (e.g. @types/node)
  const project = filePath ? await loadProject(filePath) : null;
  rememberProject(document, project);
  const ambientTypes = await loadAmbientTypesForProject(filePath, project?.types ?? []);

  // Load DOM declarations if tsconfig lib includes "dom"
  const domDeclarations = (project?.libs ?? []).some((lib) => lib.toLowerCase() === "dom")
    ? (await ensureDomProgram()).body
    : [];
  const globalDeclarationFiles = project?.globalSymbols ? await loadGlobalSymbolDeclarationFiles(project.globalSymbols.paths) : [];
  const globalDeclarations = globalDeclarationFiles.flatMap((file) => file.declarations);
  const globalDeclarationLocations = new Map(globalDeclarationFiles.flatMap((file) =>
    file.declarations.map((statement) => [
      statement,
      {
        filePath: file.filePath,
        line: statement.firstToken?.range.start.line ?? 0,
        character: statement.firstToken?.range.start.column ?? 0
      }
    ] as const)
  ));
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
    progress,
    ...(project?.baseUrl ? { baseUrl: project.baseUrl } : {}),
    uri: document.uri,
    sourceRoots,
    importMappings: project?.importMappings ?? {},
    getSessionForFilePath: getSessionForFilePathFromOpenDocuments,
    getResolvedSession: (path: string): AnalysisSession | undefined => {
      if (!watchingFiles) return undefined;
      const open = documents.get(pathToUri(path));
      return open ? analysisSessions.peekForDocument(open) : undefined;
    },
    ambientModuleDeclarations: ambientTypes.moduleDeclarations,
    ambientGlobalDeclarations: ambientTypes.globalDeclarations
  };
  const {
    externalDeclarations,
    externalDeclarationLocations,
    importedSymbols,
    invalidImportedBindings
  } =
    await collectAllImportedDeclarations(importAst, context);

  const ambientDeclarationLocations = new Map<Statement, AmbientModuleLocation>();
  for (const [statement, location] of globalDeclarationLocations) ambientDeclarationLocations.set(statement, location);
  for (const [statement, location] of domDeclarationLocations) ambientDeclarationLocations.set(statement, location);
  for (const [statement, location] of ambientTypes.globalDeclarationLocations) ambientDeclarationLocations.set(statement, location);
  return {
    externalDeclarations,
    externalDeclarationLocations,
    importedSymbols,
    invalidImportedBindings,
    experimentalDecorators: project?.decorators?.experimentalDecorators === true,
    ambientDeclarations: [...globalDeclarations, ...domDeclarations, ...ambientTypes.globalDeclarations],
    ambientDeclarationLocations,
    ambientModuleDeclarations: ambientTypes.moduleDeclarations,
    ambientModuleLocations: ambientTypes.moduleDeclarationLocations
  };
});

function indexDocument(index: ProjectIndex, document: TextDocument): void {
  const path = uriToFilePath(document.uri);
  if (path) index.upsertOpenDocument(path, document.getText()).catch(() => undefined);
}

// Mapping-specific indexes share the editor's open documents. A project
// can finish loading after the provider and its consumer have both opened.
function rememberProject(document: TextDocument, project: VexaProject | null): void {
  if (!documents.get(document.uri)) return;
  if (!project) {
    projectByUri.delete(document.uri);
    return;
  }
  projectByUri.set(document.uri, project);
  if (!project.importMappings) return;
  const index = getProjectIndex(sourceRoots, undefined, project.importMappings);
  if (workspaceIndexes.has(index)) return;
  workspaceIndexes.add(index);
  if (watchingFiles) index.enableFileWatching();
  for (const open of documents.all()) indexDocument(index, open);
}

function syncOpenDocumentWithProjectIndex(document: TextDocument): void {
  const filePath = uriToFilePath(document.uri);
  if (!filePath) return;
  for (const index of workspaceIndexes) indexDocument(index, document);
  loadProject(filePath).then(project => rememberProject(document, project)).catch(() => undefined);
}

const environment: LspServerEnvironment = {
  getSourceRoots: () => sourceRoots,
  getReferenceIndex: () => projectIndex,
  getImportMappings: (uri) => projectByUri.get(uri)?.importMappings ?? {},
  getBaseUrl: (uri) => projectByUri.get(uri)?.baseUrl,
  getCanonicalSyntax: (uri) => projectByUri.get(uri)?.canonicalSyntax ?? DEFAULT_CANONICAL_SYNTAX,
  getSessionForFilePath: getSessionForFilePathFromOpenDocuments,
  onInitialize: (params) => {
    sourceRoots = resolveSourceRoots(params);
    projectIndex = getProjectIndex(sourceRoots);
    workspaceIndexes.add(projectIndex);
    watchingFiles = params.initializationOptions?.workspaceFileWatcher === true;
    if (watchingFiles) projectIndex.enableFileWatching();
  },
  onDocumentOpenedOrChanged: syncOpenDocumentWithProjectIndex,
  onDocumentClosed: (document) => {
    const filePath = uriToFilePath(document.uri);
    projectByUri.delete(document.uri);
    if (!filePath) return;
    const session = analysisSessions.peekForDocument(document);
    for (const index of workspaceIndexes) {
      index.clearOpenDocument(filePath, { reloadDisk: true, session });
    }
  },
  workspace: {
    async prepareSharedImports(isIdle) {
      // Allow for multiple projects, with a soft time budget and a hard
      // request cap. Never start another package while the editor is busy.
      const deadline = Date.now() + 250;
      for (const shared of projectIndex.sharedPackageImports().slice(0, 4)) {
        if (!isIdle() || Date.now() >= deadline) break;
        await preparePackageImport(shared.filePath, shared.packageName, shared.names);
        await new Promise<void>(resolve => globalThis.setTimeout(resolve, 0));
      }
    },
    refreshDiagnosticsCommand: REFRESH_DIAGNOSTICS_COMMAND,
    installDependenciesCommand: INSTALL_DEPENDENCIES_COMMAND,
    installDependencies,
    onWatchedFileChanged: (filePath, listingChanged) => {
      for (const index of workspaceIndexes) index.invalidateFile(filePath, listingChanged);
    }
  }
};

startLspServer({ connection, documents, analysisSessions, environment });
