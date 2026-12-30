import { ExportStatement, ImportStatement, type Program } from "compiler/syntax/ast";
import { resolveImportTargetFilePath, type ModuleResolutionOptions } from "compiler/modulegraph/moduleResolution";

interface ReferenceFile {
  names: Set<string> | null;
  imports: Set<string>;
}

type ReferenceLoader = (path: string) => Promise<{ source?: string; ast: Program | null } | null>;
export type ReferenceProject = (path: string, from: string) => Promise<ModuleResolutionOptions>;

// A dependency outside the watched roots can re-export any local module.
// Include its consumers conservatively without retaining unwatched sources.
const outsideWorkspace = "";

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
  private order = new Map<string, number>();
  private listChanged = true;
  private pending: Promise<void> | undefined;

  invalidate(path: string, checkListing = false): void {
    this.dirty.add(path);
    if (checkListing || !this.order.has(path)) this.listChanged = true;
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
    if (!file) return;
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
    for (let i = 0; i < work.length; i += 16) {
      await Promise.all(work.slice(i, i + 16).map(async path => {
        if (!this.order.has(path)) return;
        const session = await load(path);
        if (!session) return this.replace(path, null);
        const imports = new Set<string>();
        for (const node of session.ast?.body ?? []) {
          if (!(node instanceof ImportStatement || node instanceof ExportStatement) || !node.from) continue;
          const from = node.from.value;
          // Keep the failed .vx probes too. Opening a missing module then
          // connects its existing importers without visiting them again.
          const target = await resolveImportTargetFilePath(path, from, { ...await project(path, from), dependencies: imports });
          if (target?.endsWith(".vx") && !this.order.has(target)) imports.add(outsideWorkspace);
        }
        for (const target of imports) if (target && !target.endsWith(".vx")) imports.delete(target);
        this.replace(path, { names: referenceNames(session.source), imports });
      }));
    }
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
    const paths = new Set<string>();
    if (target.endsWith(".vx")) {
      paths.add(target);
      paths.add(outsideWorkspace);
      for (const path of paths) {
        const users = this.importers.get(path);
        if (users) for (const importer of users) paths.add(importer);
      }
    } else {
      for (const path of this.order.keys()) paths.add(path);
    }
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
    return [...paths].filter(path => this.order.has(path) &&
      (path === target || !identifier || this.files.get(path)?.names?.has(name) !== false))
      .sort((a, b) => this.order.get(a)! - this.order.get(b)!);
  }
}
