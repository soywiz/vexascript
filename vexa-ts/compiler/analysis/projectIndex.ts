import { ClassStatement, ExportStatement, FunctionStatement, ImportStatement, InterfaceStatement, TypeAliasStatement, VarStatement } from "compiler/syntax/ast";
import type { Identifier, Program, Statement } from "compiler/syntax/ast";
import type { Analysis } from "./Analysis";
import { ReferenceIndex, type ReferenceProject } from "./referenceIndex";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { compileParsedSource } from "compiler/compile";
import { parseSource } from "compiler/parse";
import { resolveImportTargetFilePath } from "compiler/modulegraph/moduleResolution";
import { dirname, extname, relative, resolve } from "compiler/utils/path";
import { vfs, type Vfs, type VfsDirEntry } from "compiler/vfs";

export interface ProjectSessionLike {
  source?: string;
  ast: Program | null;
  analysis: Analysis | null;
}

export interface ProjectContext {
  sourceRoots?: string[];
  vfs?: Vfs;
  importMappings?: Readonly<Record<string, string>>;
  baseUrl?: string;
  getSessionForFilePath?: (filePath: string, requiredName?: string) => ProjectSessionLike | null | Promise<ProjectSessionLike | null>;
}

export interface ProjectIndexMetrics {
  sessionRequests: number;
  indexedDataRequests: number;
  openOverrideHits: number;
  openSessionBuilds: number;
  pendingOpenSessionReuses: number;
  diskSessionRequests: number;
  diskSessionCacheHits: number;
  diskSessionCacheMisses: number;
  pendingDiskSessionReuses: number;
  diskStatCalls: number;
  diskReadCalls: number;
  diskSessionBuilds: number;
  analysisBuilds: number;
  referenceBuilds: number;
  referenceAnalysisBuilds: number;
}

function emptyProjectIndexMetrics(): ProjectIndexMetrics {
  return {
    sessionRequests: 0,
    indexedDataRequests: 0,
    openOverrideHits: 0,
    openSessionBuilds: 0,
    pendingOpenSessionReuses: 0,
    diskSessionRequests: 0,
    diskSessionCacheHits: 0,
    diskSessionCacheMisses: 0,
    pendingDiskSessionReuses: 0,
    diskStatCalls: 0,
    diskReadCalls: 0,
    diskSessionBuilds: 0,
    analysisBuilds: 0,
    referenceBuilds: 0,
    referenceAnalysisBuilds: 0
  };
}

export type ProjectTopLevelDeclarationKind = "class" | "interface" | "type" | "function" | "variable";

export interface ProjectTopLevelDeclaration {
  name: string;
  kind: ProjectTopLevelDeclarationKind;
  receiverType?: string;
  memberKind?: "property" | "method";
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface ProjectImportBinding {
  importedName: string;
  from: string;
  targetFilePath: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

interface SharedPackageImport {
  filePath: string;
  packageName: string;
  names: string[];
  count: number;
}

interface IndexedFileData {
  declarations: ProjectTopLevelDeclaration[];
  imports: ProjectImportBinding[];
}

interface CachedDiskSession {
  source: string;
  session?: ProjectSessionLike;
  indexed?: Promise<IndexedFileData>;
}

// Reject only impossible matches. Array receivers can be written as T[],
// and an int receiver also sees extensions declared on number.
function mayContainName(source: string, name: string | undefined): boolean {
  return !name || !/^[a-zA-Z_$][a-zA-Z_$0-9]*$/.test(name) ||
    source.includes(name) || source.includes("\\u") ||
    (name === "Array" && source.includes("[")) || (name === "int" && source.includes("number"));
}

interface OpenFileOverride {
  source: string;
  session: ProjectSessionLike;
  indexed: IndexedFileData;
}

interface PendingOpenFileOverride {
  source: string;
  session: ProjectSessionLike;
  result: Promise<void>;
}

function nodeRange(node: {
  firstToken?: { range: { start: { line: number; column: number } } };
  lastToken?: { range: { end: { line: number; column: number } } };
}): { start: { line: number; character: number }; end: { line: number; character: number } } | null {
  if (!node.firstToken || !node.lastToken) {
    return null;
  }
  return {
    start: {
      line: node.firstToken.range.start.line,
      character: node.firstToken.range.start.column
    },
    end: {
      line: node.lastToken.range.end.line,
      character: node.lastToken.range.end.column
    }
  };
}

function extensionMemberMetadata(
  receiverType: Identifier | undefined,
  memberKind: "property" | "method"
): Pick<ProjectTopLevelDeclaration, "receiverType" | "memberKind"> {
  if (!receiverType) {
    return {};
  }
  return {
    receiverType: receiverType.name,
    memberKind
  };
}

function pushVariableDeclarations(
  declarations: ProjectTopLevelDeclaration[],
  variableStatement: VarStatement,
  bindingNames: Iterable<Identifier>
): void {
  for (const identifier of bindingNames) {
    const range = nodeRange(identifier);
    if (!range) {
      continue;
    }
    declarations.push({
      name: identifier.name,
      kind: "variable",
      ...extensionMemberMetadata(variableStatement.receiverType, "property"),
      range
    });
  }
}

export function collectTopLevelDeclarationsFromAst(ast: Program | null): ProjectTopLevelDeclaration[] {
  if (!ast) {
    return [];
  }
  const declarations: ProjectTopLevelDeclaration[] = [];

  for (const originalStatement of ast.body) {
    const statement: Statement = originalStatement instanceof ExportStatement && (originalStatement as ExportStatement).declaration
      ? (originalStatement as ExportStatement).declaration!
      : originalStatement;
    if (statement instanceof ClassStatement) {
      const classStatement = statement as ClassStatement;
      const range = nodeRange(classStatement.name);
      if (range) {
        declarations.push({
          name: classStatement.name.name,
          kind: "class",
          range
        });
      }
      continue;
    }

    if (statement instanceof InterfaceStatement) {
      const interfaceStatement = statement as InterfaceStatement;
      const range = nodeRange(interfaceStatement.name);
      if (range) {
        declarations.push({
          name: interfaceStatement.name.name,
          kind: "interface",
          range
        });
      }
      continue;
    }

    if (statement instanceof TypeAliasStatement) {
      const typeAliasStatement = statement as TypeAliasStatement;
      const range = nodeRange(typeAliasStatement.name);
      if (range) {
        declarations.push({
          name: typeAliasStatement.name.name,
          kind: "type",
          range
        });
      }
      continue;
    }

    if (statement instanceof FunctionStatement) {
      const functionStatement = statement as FunctionStatement;
      const range = nodeRange(functionStatement.name);
      if (range) {
        declarations.push({
          name: functionStatement.name.name,
          kind: "function",
          ...extensionMemberMetadata(functionStatement.receiverType, "method"),
          range
        });
      }
      continue;
    }

    if (statement instanceof VarStatement) {
      const variableStatement = statement as VarStatement;
      if (variableStatement.declarations && variableStatement.declarations.length > 0) {
        for (const declaration of variableStatement.declarations) {
          pushVariableDeclarations(declarations, variableStatement, bindingIdentifiers(declaration.name));
        }
      } else {
        pushVariableDeclarations(declarations, variableStatement, bindingIdentifiers(variableStatement.name));
      }
      continue;
    }
  }

  return declarations;
}

async function indexFileData(
  ast: Program | null,
  filePath: string,
  vfs: Vfs,
  importMappings: Readonly<Record<string, string>>
): Promise<IndexedFileData> {
  if (!ast) {
    return { declarations: [], imports: [] };
  }

  const declarations = collectTopLevelDeclarationsFromAst(ast);
  const imports: ProjectImportBinding[] = [];

  for (const originalStatement of ast.body) {
    const statement: Statement = originalStatement instanceof ExportStatement && (originalStatement as ExportStatement).declaration
      ? (originalStatement as ExportStatement).declaration!
      : originalStatement;

    if (statement instanceof ImportStatement) {
      const importStatement = statement as ImportStatement;
      const targetFilePath = await resolveImportTargetFilePath(filePath, importStatement.from.value, { vfs, importMappings });
      if (!targetFilePath) {
        continue;
      }
      for (const specifier of importStatement.specifiers) {
        const range = nodeRange(specifier.imported);
        if (!range) {
          continue;
        }
        imports.push({
          importedName: specifier.imported.name,
          from: importStatement.from.value,
          targetFilePath,
          range
        });
      }
    }
  }

  return { declarations, imports };
}

const VFS_KEYS = new WeakMap<Vfs, number>();
let nextVfsKey = 1;

function vfsKey(vfs: Vfs): number {
  let key = VFS_KEYS.get(vfs);
  if (!key) {
    key = nextVfsKey;
    nextVfsKey += 1;
    VFS_KEYS.set(vfs, key);
  }
  return key;
}

function importMappingsKey(importMappings: Readonly<Record<string, string>> = {}): string {
  return Object.entries(importMappings)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([specifier, target]) => `${specifier}=${resolve(target)}`)
    .join("|");
}

function rootsKey(
  sourceRoots: string[],
  vfsValue: Vfs = vfs(),
  importMappings: Readonly<Record<string, string>> = {}
): string {
  const roots = sourceRoots.length === 0
    ? "<empty>"
    : [...sourceRoots].map((root) => resolve(root)).sort().join("|");
  return `${vfsKey(vfsValue)}:${roots}:${importMappingsKey(importMappings)}`;
}

const WORKSPACE_BATCH_SIZE = 16;

interface WorkspaceDirectory {
  path: string;
  children: WorkspaceDirectory[];
  files: string[];
}

export class ProjectIndex {
  private readonly sourceRoots: string[];
  private readonly vfs: Vfs;
  private importMappings: Readonly<Record<string, string>>;
  private readonly diskSessions = new Map<string, CachedDiskSession | null>();
  private readonly pendingDiskSessions = new Map<string, Promise<CachedDiskSession | null>>();
  private readonly openOverrides = new Map<string, OpenFileOverride>();
  private readonly pendingOpenOverrides = new Map<string, PendingOpenFileOverride>();
  private metrics = emptyProjectIndexMetrics();
  private watchedFiles: Promise<string[]> | undefined;
  private watchingFiles = false;
  private references: ReferenceIndex | undefined;

  /** Only clients reporting workspace file changes can reuse directory listings. */
  enableFileWatching(): void {
    this.watchingFiles = true;
  }

  constructor(sourceRoots: string[], vfsValue: Vfs = vfs(), importMappings: Readonly<Record<string, string>> = {}) {
    this.sourceRoots = [...sourceRoots];
    this.vfs = vfsValue;
    this.importMappings = importMappings;
  }

  getMetrics(): Readonly<ProjectIndexMetrics> {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics = emptyProjectIndexMetrics();
  }

  setSourceRoots(sourceRoots: string[], importMappings: Readonly<Record<string, string>> = this.importMappings): void {
    const configurationChanged = rootsKey(this.sourceRoots, this.vfs, this.importMappings)
      !== rootsKey(sourceRoots, this.vfs, importMappings);
    this.sourceRoots.length = 0;
    this.sourceRoots.push(...sourceRoots);
    this.importMappings = importMappings;
    if (configurationChanged) {
      this.references = undefined;
      this.watchedFiles = undefined;
      this.diskSessions.clear();
      this.pendingDiskSessions.clear();
    }
  }

  // Use only syntax already read for workspace symbols. Sibling files
  // resolve a bare specifier from the same package lookup directory.
  sharedPackageImports(): SharedPackageImport[] {
    const groups = new Map<string, SharedPackageImport>();
    for (const [filePath, entry] of this.diskSessions) {
      const ast = (this.openOverrides.get(filePath) ?? entry)?.session?.ast;
      if (!ast) continue;
      const seen = new Set<string>();
      for (const statement of ast.body) {
        if (!(statement instanceof ImportStatement) || statement.defaultImport || statement.namespaceImport ||
          statement.typeOnly || !statement.specifiers.some(specifier => !specifier.typeOnly)) continue;
        const packageName = statement.from.value;
        if (!/^[a-zA-Z0-9@_][a-zA-Z0-9@_./-]*$/.test(packageName) || packageName.includes("..") || this.importMappings[packageName]) continue;
        const names = statement.specifiers.map(item => item.imported.name).sort();
        if (!names.length) continue;
        const key = [dirname(filePath), packageName, ...names].join("\0");
        if (seen.has(key)) continue;
        seen.add(key);
        const group = groups.get(key) ?? { filePath, packageName, names, count: 0 };
        group.count++;
        groups.set(key, group);
      }
    }
    return [...groups.values()].filter(group => group.count > 1).sort((a, b) => b.count - a.count);
  }

  async scanMyFiles(requiredName?: string): Promise<string[]> {
    const disk = this.watchingFiles
      ? await (this.watchedFiles ??= this.readWorkspaceFiles())
      : await this.readWorkspaceFiles();
    // Keep the watched disk listing independent from open buffers. New files
    // can provide declarations before the first save, even during indexing.
    const files: string[] = [];
    const open = new Set([...this.openOverrides.keys(), ...this.pendingOpenOverrides.keys()]);
    for (const path of disk) {
      // A cached negative match needs no session request. New, changed and
      // open files must still go through the ordinary resolution path.
      if (!open.delete(path) && requiredName) {
        const cached = this.diskSessions.get(path);
        if (cached && !mayContainName(cached.source, requiredName)) continue;
      }
      files.push(path);
    }
    for (const path of open) {
      if (extname(path) !== ".vx") continue;
      if (this.sourceRoots.some(root => relative(root, path).split("/").every(
        part => part !== "node_modules" && !part.startsWith(".")
      ))) files.push(path);
    }
    return files;
  }

  private async readWorkspaceFiles(): Promise<string[]> {
    const directory = (path: string): WorkspaceDirectory => ({ path, children: [], files: [] });
    const stack = this.sourceRoots.map(directory);
    const queue = stack.slice();
    // Batch across parent boundaries so a long tail of single-child
    // directories does not serialize the first workspace search.
    for (let i = 0; i < queue.length;) {
      const batch = queue.slice(i, i + WORKSPACE_BATCH_SIZE);
      i += batch.length;
      await Promise.all(batch.map(async current => {
        let entries: VfsDirEntry[];
        try {
          entries = await this.vfs.readDir(current.path);
        } catch {
          return;
        }
        for (const entry of entries) {
          if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
          if (entry.isDirectory) {
            current.children.push(directory(resolve(current.path, entry.name)));
          } else if (entry.isFile && extname(entry.name) === ".vx") {
            current.files.push(resolve(current.path, entry.name));
          }
        }
      }));
      for (const current of batch) for (const child of current.children) queue.push(child);
    }

    // Depth-first order breaks ties between auto-import providers.
    const files: string[] = [];
    while (stack.length) {
      const current = stack.pop()!;
      for (const file of current.files) files.push(file);
      for (const child of current.children) stack.push(child);
    }
    return files;
  }

  // Workspace searches only need syntax. Type-check a file when a semantic
  // request first asks for it, sharing the same parse and the same result.
  private createSession(source: string): ProjectSessionLike {
    const parsed = parseSource(source);
    let analysis: Analysis | null | undefined;
    const metrics = this.metrics;
    return {
      source,
      ast: parsed.ast,
      get analysis(): Analysis | null {
        if (analysis === undefined) {
          metrics.analysisBuilds += 1;
          analysis = compileParsedSource(parsed).analysis;
        }
        return analysis ?? null;
      }
    };
  }

  async upsertOpenDocument(filePath: string, source: string): Promise<void> {
    const normalized = resolve(filePath);
    if (this.openOverrides.get(normalized)?.source === source) {
      // Undo can restore the indexed version while a later edit is still
      // resolving imports. Do not let that edit replace the restored index.
      if (this.pendingOpenOverrides.delete(normalized)) this.references?.invalidate(normalized);
      return;
    }
    const existingPending = this.pendingOpenOverrides.get(normalized);
    if (existingPending?.source === source) {
      this.metrics.pendingOpenSessionReuses += 1;
      return existingPending.result;
    }
    this.references?.invalidate(normalized);
    this.metrics.openSessionBuilds += 1;
    const session = this.createSession(source);
    const pending: PendingOpenFileOverride = {
      source,
      session,
      result: Promise.resolve()
    };
    pending.result = indexFileData(session.ast, normalized, this.vfs, this.importMappings)
      .then((indexed) => {
        if (this.pendingOpenOverrides.get(normalized) === pending) {
          this.openOverrides.set(normalized, { source, session, indexed });
        }
      })
      .finally(() => {
        if (this.pendingOpenOverrides.get(normalized) === pending) {
          this.pendingOpenOverrides.delete(normalized);
        }
      });
    this.pendingOpenOverrides.set(normalized, pending);
    return pending.result;
  }

  clearOpenDocument(filePath: string, options?: { reloadDisk: boolean; session?: ProjectSessionLike | undefined }): void {
    const normalized = resolve(filePath);
    const open = this.pendingOpenOverrides.get(normalized) ?? this.openOverrides.get(normalized);
    const session = options?.session;
    if (normalized.endsWith(".vx")) {
      this.references?.invalidate(normalized, true, session?.source === open?.source ? session : undefined);
    } else {
      this.references = undefined;
    }
    // Closing an overlay changes the visible text. The watcher reports
    // physical creates and deletes independently of the editor lifecycle.
    if (options?.reloadDisk) this.forgetDisk(normalized);
    this.openOverrides.delete(normalized);
    this.pendingOpenOverrides.delete(normalized);
  }

  invalidateFile(filePath: string, listingChanged = true): void {
    if (listingChanged) this.watchedFiles = undefined;
    const normalized = resolve(filePath);
    if (normalized.endsWith(".vx")) this.references?.invalidate(normalized, listingChanged);
    else this.references = undefined;
    this.forgetDisk(normalized);
  }

  private forgetDisk(normalized: string): void {
    this.diskSessions.delete(normalized);
    this.pendingDiskSessions.delete(normalized);
  }

  async referenceCandidates(target: string, name: string, project: ReferenceProject =
    async () => ({ vfs: this.vfs, importMappings: this.importMappings })): Promise<string[]> {
    const graph = this.watchingFiles ? (this.references ??= new ReferenceIndex()) : new ReferenceIndex();
    return graph.candidates(target, name, () => this.scanMyFiles(), async path => {
      this.metrics.referenceBuilds++;
      const open = this.pendingOpenOverrides.get(path) ?? this.openOverrides.get(path);
      if (open) return open.session;
      const disk = await this.getDiskSession(path, true);
      return disk?.session ?? disk;
    }, project);
  }

  peekClosedAnalysis(path: string): ProjectSessionLike | undefined {
    return this.references?.peekClosedAnalysis(resolve(path));
  }

  referenceAnalysis(path: string, session: ProjectSessionLike, build: () => Promise<ProjectSessionLike>): Promise<ProjectSessionLike> {
    const analyze = () => {
      this.metrics.referenceAnalysisBuilds++;
      return build();
    };
    if (!this.references || session.source === undefined || this.pendingOpenOverrides.has(path) || this.openOverrides.has(path) ||
      this.diskSessions.get(path)?.session !== session) return analyze();
    return this.references.closedAnalysis(path, session.source, analyze);
  }

  private async loadDiskSession(normalized: string, listedFile: boolean): Promise<CachedDiskSession | null> {
    // A directory listing already established the file kind. The read still
    // handles entries removed between discovery and indexing.
    if (!listedFile) {
      try {
        this.metrics.diskStatCalls += 1;
        const stats = await this.vfs.stat(normalized);
        if (!stats || stats.isFile === false) return null;
      } catch {
        return null;
      }
    }
    let source;
    try {
      this.metrics.diskReadCalls += 1;
      source = await this.vfs.readFile(normalized);
    } catch {
      return null;
    }
    if (source === null) {
      return null;
    }
    return { source };
  }

  private diskSession(entry: CachedDiskSession): ProjectSessionLike {
    const cached = entry.session;
    if (cached) return cached;
    this.metrics.diskSessionBuilds += 1;
    const session = this.createSession(entry.source);
    entry.session = session;
    return session;
  }

  private async getDiskSession(filePath: string, listedFile = false): Promise<CachedDiskSession | null> {
    const normalized = resolve(filePath);
    this.metrics.diskSessionRequests += 1;
    if (this.diskSessions.has(normalized)) {
      this.metrics.diskSessionCacheHits += 1;
      return this.diskSessions.get(normalized) ?? null;
    }
    const pending = this.pendingDiskSessions.get(normalized);
    if (pending) {
      this.metrics.pendingDiskSessionReuses += 1;
      return pending;
    }

    this.metrics.diskSessionCacheMisses += 1;
    let promise: Promise<CachedDiskSession | null>;
    promise = this.loadDiskSession(normalized, listedFile).then((loaded) => {
      if (this.pendingDiskSessions.get(normalized) === promise) {
        this.diskSessions.set(normalized, loaded);
      }
      return loaded;
    }).finally(() => {
      if (this.pendingDiskSessions.get(normalized) === promise) {
        this.pendingDiskSessions.delete(normalized);
      }
    });
    this.pendingDiskSessions.set(normalized, promise);
    return promise;
  }

  async getSessionForFilePath(filePath: string, requiredName?: string): Promise<ProjectSessionLike | null> {
    this.metrics.sessionRequests += 1;
    const normalized = resolve(filePath);
    // Syntax is available synchronously, before import indexing finishes.
    const open = this.pendingOpenOverrides.get(normalized) ?? this.openOverrides.get(normalized);
    if (open) {
      this.metrics.openOverrideHits += 1;
      return open.session;
    }

    const disk = await this.getDiskSession(normalized);
    return disk && mayContainName(disk.source, requiredName) ? this.diskSession(disk) : null;
  }

  async getIndexedFileData(filePath: string, requiredName?: string, listedFile = false): Promise<IndexedFileData | null> {
    this.metrics.indexedDataRequests += 1;
    const normalized = resolve(filePath);
    // A newer change or undo may supersede the index while we wait.
    for (;;) {
      const pending = this.pendingOpenOverrides.get(normalized);
      if (!pending) break;
      await pending.result;
    }
    const open = this.openOverrides.get(normalized);
    if (open) {
      this.metrics.openOverrideHits += 1;
      return open.indexed;
    }
    const disk = await this.getDiskSession(normalized, listedFile);
    if (!disk || !mayContainName(disk.source, requiredName)) return null;
    const indexed = disk.indexed ?? indexFileData(this.diskSession(disk).ast, normalized, this.vfs, this.importMappings);
    disk.indexed = indexed;
    return indexed;
  }

  async findTopLevelDeclaration(filePath: string, name: string): Promise<ProjectTopLevelDeclaration | null> {
    const indexed = await this.getIndexedFileData(filePath);
    if (!indexed) {
      return null;
    }
    return indexed.declarations.find((declaration) => declaration.name === name) ?? null;
  }

  async findFilesImportingSymbol(targetFilePath: string, symbolName: string): Promise<Array<{
    importerFilePath: string;
    importRange: ProjectImportBinding["range"];
  }>> {
    const normalizedTarget = resolve(targetFilePath);
    const matches: Array<{
      importerFilePath: string;
      importRange: ProjectImportBinding["range"];
    }> = [];

    for (const importerFilePath of await this.scanMyFiles()) {
      const indexed = await this.getIndexedFileData(importerFilePath);
      if (!indexed) {
        continue;
      }

      for (const binding of indexed.imports) {
        if (
          resolve(binding.targetFilePath) === normalizedTarget &&
          binding.importedName === symbolName
        ) {
          matches.push({
            importerFilePath,
            importRange: binding.range
          });
        }
      }
    }

    return matches;
  }

  async collectWorkspaceTopLevelDeclarations(query: string, receiverType?: string): Promise<Array<{
    filePath: string;
    declaration: ProjectTopLevelDeclaration;
  }>> {
    const normalizedQuery = query.trim().toLowerCase();
    const matches: Array<{
      filePath: string;
      declaration: ProjectTopLevelDeclaration;
    }> = [];

    const paths = await this.scanMyFiles(receiverType);
    for (let start = 0; start < paths.length; start += WORKSPACE_BATCH_SIZE) {
      const batch = paths.slice(start, start + WORKSPACE_BATCH_SIZE);
      const indexed = await Promise.all(batch.map(path => this.getIndexedFileData(path, receiverType, true)));
      for (let i = 0; i < batch.length; i++) {
        for (const declaration of indexed[i]?.declarations ?? []) {
          if (normalizedQuery && !declaration.name.toLowerCase().includes(normalizedQuery)) continue;
          matches.push({ filePath: batch[i]!, declaration });
        }
      }
    }

    return matches;
  }
}

const PROJECT_INDEXES = new Map<string, ProjectIndex>();

export function getProjectIndex(
  sourceRoots: string[],
  vfsValue: Vfs = vfs(),
  importMappings: Readonly<Record<string, string>> = {}
): ProjectIndex {
  const key = rootsKey(sourceRoots, vfsValue, importMappings);
  const existing = PROJECT_INDEXES.get(key);
  if (existing) {
    existing.setSourceRoots(sourceRoots, importMappings);
    return existing;
  }
  const created = new ProjectIndex(sourceRoots, vfsValue, importMappings);
  PROJECT_INDEXES.set(key, created);
  return created;
}

export async function scanProjectMyFiles(
  sourceRoots: string[],
  vfsValue: Vfs = vfs(),
  importMappings: Readonly<Record<string, string>> = {}
): Promise<string[]> {
  return getProjectIndex(sourceRoots, vfsValue, importMappings).scanMyFiles();
}

export async function getProjectSessionForFilePath(
  filePath: string,
  context: ProjectContext,
  requiredName?: string,
  fallbackIndex?: ProjectIndex
): Promise<ProjectSessionLike | null> {
  if (context.getSessionForFilePath) {
    const provided = await context.getSessionForFilePath(filePath, requiredName);
    if (provided) {
      return provided;
    }
  }

  const sourceRoots = context.sourceRoots ?? [];
  const index = fallbackIndex ?? getProjectIndex(sourceRoots, context.vfs, context.importMappings);
  return index.getSessionForFilePath(filePath, requiredName);
}
