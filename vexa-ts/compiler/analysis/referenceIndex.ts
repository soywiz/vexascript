import { ExportStatement, ImportStatement, type Program } from "compiler/syntax/ast";
import { TokenType, TokenizeError, visitTokens } from "compiler/lexer/tokenizer";
import type { ProjectSessionLike } from "./projectIndex";
import { resolveImportTargetFilePath, type ModuleResolutionOptions } from "compiler/modulegraph/moduleResolution";

interface ReferenceFile {
  names: Set<string> | null;
  imports: Set<string>;
}

interface ClosedAnalysis {
  source: string;
  result: Promise<ProjectSessionLike>;
  session?: ProjectSessionLike;
}

type ReferenceLoader = (path: string) => Promise<{ source?: string; ast?: Program | null } | null>;
export type ReferenceProject = (path: string, from: string) => Promise<ModuleResolutionOptions>;

// A dependency outside the watched roots can re-export any local module.
// Include its consumers conservatively without retaining unwatched sources.
const outsideWorkspace = "";
const closedAnalysisLimit = 4;

// Reuse existing syntax. For unparsed files the lexer alone identifies
// possible static imports, including side effects and re-exports. The
// semantic pass checks each surviving candidate against the declaration.
function referenceImports(source?: string, ast?: Program | null): string[] {
  const paths: string[] = [];
  if (ast) {
    for (const node of ast.body) {
      if ((node instanceof ImportStatement || node instanceof ExportStatement) && node.from) paths.push(node.from.value);
    }
  } else if (source && (source.includes("import") || source.includes("export") && source.includes("from"))) {
    let afterKeyword = false;
    try {
      visitTokens(source, { jsx: true }, token => {
        if (afterKeyword && token.type === TokenType.STRING) paths.push(token.value);
        afterKeyword = token.type === TokenType.IDENTIFIER && (token.value === "from" || token.value === "import");
      });
    } catch (error) {
      if (!(error instanceof TokenizeError)) throw error;
    }
  }
  return paths;
}

// This is a conservative filter, never the source of a reference. Include
// quoted keys and template expressions. Escapes may spell a name indirectly.
function referenceNames(source: string | undefined): Set<string> | null {
  if (source === undefined || source.includes("\\")) return null;
  return new Set<string>(source.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []);
}

export class ReferenceIndex {
  private readonly files = new Map<string, ReferenceFile>();
  private readonly importers = new Map<string, Set<string>>();
  private readonly dirty = new Set<string>();
  private readonly closed = new Map<string, ClosedAnalysis>();
  private order = new Map<string, number>();
  private listChanged = true;
  private pending: Promise<void> | undefined;

  invalidate(path: string, checkListing = false, session?: ProjectSessionLike): void {
    if (this.closed.size) {
      for (const importer of this.reachable(path)) this.closed.delete(importer);
    }
    // On close, keep a resolved snapshot only if its imports were indexed.
    // Its source must still match the disk text on the next search.
    const source = session?.source;
    if (session && typeof source === "string" && session.analysis && this.canReuseAnalysis(path)) {
      this.remember(path, { source, result: Promise.resolve(session), session });
    }
    this.dirty.add(path);
    if (checkListing || !this.order.has(path)) this.listChanged = true;
  }

  private reachable(target: string): Set<string> {
    const paths = new Set<string>([target]);
    for (const path of paths) {
      const users = this.importers.get(path);
      if (users) for (const importer of users) paths.add(importer);
    }
    return paths;
  }

  private canReuseAnalysis(path: string): boolean {
    return !this.pending && !this.dirty.size && this.files.has(path) &&
      (!this.importers.has(outsideWorkspace) || !this.reachable(outsideWorkspace).has(path));
  }

  peekClosedAnalysis(path: string): ProjectSessionLike | undefined {
    const entry = this.closed.get(path);
    return entry && this.canReuseAnalysis(path) ? entry.session : undefined;
  }

  private remember(path: string, entry: ClosedAnalysis): void {
    this.closed.delete(path);
    this.closed.set(path, entry);
    if (this.closed.size > closedAnalysisLimit) {
      const oldest = this.closed.keys().next().value;
      if (typeof oldest === "string") this.closed.delete(oldest);
    }
  }

  // Publish the promise before awaiting it so a concurrent search shares
  // the build and an edit can evict it.
  closedAnalysis(path: string, source: string, build: () => Promise<ProjectSessionLike>): Promise<ProjectSessionLike> {
    if (!this.canReuseAnalysis(path)) return build();
    const hit = this.closed.get(path);
    if (hit && hit.source === source) {
      this.remember(path, hit);
      return hit.result;
    }
    const entry: ClosedAnalysis = { source, result: build() };
    entry.result.then(session => {
      entry.session = session;
    }, () => {
      if (this.closed.get(path) === entry) this.closed.delete(path);
    });
    this.remember(path, entry);
    return entry.result;
  }

  private replace(path: string, file: ReferenceFile | null): void {
    const previous = this.files.get(path);
    if (previous) {
      for (const target of previous.imports) {
        const users = this.importers.get(target)!;
        users.delete(path);
        if (!users.size) this.importers.delete(target);
      }
      this.files.delete(path);
    }
    if (!file) {
      this.closed.delete(path);
      return;
    }
    this.files.set(path, file);
    for (const target of file.imports) {
      const users = this.importers.get(target);
      if (users) users.add(path);
      else this.importers.set(target, new Set<string>([path]));
    }
  }

  private async refresh(list: () => Promise<string[]>, load: ReferenceLoader, project: ReferenceProject): Promise<void> {
    if (this.listChanged) {
      this.listChanged = false;
      const paths = await list();
      const order = new Map(paths.map((path, i) => [path, i]));
      for (const path of this.order.keys()) if (!order.has(path)) this.replace(path, null);
      for (const path of paths) if (!this.order.has(path)) this.dirty.add(path);
      this.order = order;
    }
    const work = [...this.dirty];
    this.dirty.clear();
    const fileExistsCache = new Map<string, Promise<boolean>>();
    // Keep the I/O bound independent of workspace size. A slow import
    // resolution should occupy just one slot until it finishes.
    let next = 0;
    const worker = async () => {
      while (next < work.length) {
        const path = work[next++]!;
        if (!this.order.has(path)) continue;
        const session = await load(path);
        if (!session) {
          this.replace(path, null);
          continue;
        }
        const imports = new Set<string>();
        for (const from of referenceImports(session.source, session.ast)) {
          // Keep the failed .vx probes too. Opening a missing module then
          // connects its existing importers without visiting them again.
          const target = await resolveImportTargetFilePath(path, from, {
            ...await project(path, from), dependencies: imports, fileExistsCache
          });
          if (target?.endsWith(".vx") && !this.order.has(target)) imports.add(outsideWorkspace);
        }
        for (const target of imports) if (target && !target.endsWith(".vx")) imports.delete(target);
        this.replace(path, { names: referenceNames(session.source), imports });
      }
    };
    // A retry must not race writes from a previous failed refresh.
    const results = await Promise.allSettled(Array.from({ length: Math.min(64, work.length) }, worker));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  async candidates(target: string, name: string, list: () => Promise<string[]>, load: ReferenceLoader,
    project: ReferenceProject): Promise<string[]> {
    // Edits can arrive while a cold scan is suspended. Drain those edits
    // before exposing the graph, sharing the scan across concurrent queries.
    while (this.pending || this.listChanged || this.dirty.size) {
      this.pending ??= this.refresh(list, load, project).catch(error => {
        this.listChanged = true;
        for (const path of this.order.keys()) this.dirty.add(path);
        throw error;
      }).finally(() => { this.pending = undefined; });
      await this.pending;
    }
    const paths = target.endsWith(".vx") ? this.reachable(target) : new Set<string>(this.order.keys());
    if (this.importers.has(outsideWorkspace)) {
      for (const path of this.reachable(outsideWorkspace)) paths.add(path);
    }
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
    return [...paths].filter(path => this.order.has(path) &&
      (path === target || !identifier || this.files.get(path)?.names?.has(name) !== false))
      .sort((a, b) => this.order.get(a)! - this.order.get(b)!);
  }
}
