import { describe, expect, it, join, mkdir, mkdtemp, rm, tmpdir, writeFile } from "../test/expect";
import { Vfs, VfsDirEntry } from "../vfs";
import { getProjectIndex } from "./projectIndex";
import { ReferenceIndex } from "./referenceIndex";

describe("ProjectIndex", () => {
  it("keeps reading other reference candidates while one file is slow", async () => {
    const files = Array.from({ length: 130 }, (_, i) => "/root/" + i + ".vx");
    let active = 0;
    let peak = 0;
    let completed = 0;
    let firstFinishedAfter = 0;
    const index = new ReferenceIndex();
    await index.candidates(files[0]!, "x", async () => files, async path => {
      peak = Math.max(peak, ++active);
      if (path === files[0]) {
        for (let i = 0; i < 20; i++) await Promise.resolve();
        firstFinishedAfter = completed;
      } else {
        await Promise.resolve();
      }
      completed++;
      active--;
      return { source: "val x = 1" };
    }, async () => ({}));
    expect(peak).toBeLessThanOrEqual(64);
    expect(firstFinishedAfter).toBe(129);
  });

  it("evicts pending analyses through re-exports and retries after a failure", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-pending-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = join(root, "point.vx");
    const client = join(root, "client.vx");
    await writeFile(owner, "class Point(val x: number)");
    await writeFile(join(root, "bridge.vx"), 'export * from "./point"');
    await writeFile(client, 'import { Point } from "./bridge"\nval n = Point(1).x');
    const index = getProjectIndex([root]);
    index.enableFileWatching();
    await index.referenceCandidates(owner, "x");
    const session = (await index.getSessionForFilePath(client))!;
    const analyze = (build: () => Promise<typeof session>) => index.referenceAnalysis(client, session, build);
    const failed = async () => { throw new Error("cancelled"); };
    const cancelled = await analyze(failed).catch(() => null);
    expect(cancelled).toBeNull();
    let finish: ((value: typeof session) => void) | undefined;
    const pending = analyze(() => new Promise(resolve => { finish = resolve; }));
    expect(index.peekClosedAnalysis(client)).toBeUndefined();
    index.invalidateFile(owner, false);
    await index.referenceCandidates(owner, "x");
    const current = { ...session };
    expect(await analyze(async () => current)).toBe(current);
    finish!(session);
    await pending;
    expect(await analyze(failed)).toBe(current);
    expect(index.peekClosedAnalysis(client)).toBe(current);
    index.invalidateFile(owner, false);
    expect(index.peekClosedAnalysis(client)).toBeUndefined();
    expect(index.getMetrics().referenceAnalysisBuilds).toBe(3);
  });

  it("indexes disk edges from tokens without parsing unrelated files", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-tokens-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = join(root, "point.vx");
    const client = join(root, "client.vx");
    await writeFile(owner, "class Point(val x: number)");
    await writeFile(join(root, "bridge.vx"), 'export * from /* comment */ "./po\\u0069nt"');
    await writeFile(client, 'import { Point } from\n "./bridge"\nval n = Point(1).x');
    await writeFile(join(root, "other.vx"), '// import { Point } from "./point"\nval x = 1');
    const index = getProjectIndex([root]);
    index.enableFileWatching();
    // Escapes also disable the name filter for the barrel itself.
    expect((await index.referenceCandidates(owner, "x")).sort()).toEqual([join(root, "bridge.vx"), client, owner]);
    expect(index.getMetrics().diskSessionBuilds).toBe(0);
  });

  it("drains edits arriving during a shared cold scan before returning candidates", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-edit-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = join(root, "point.vx");
    const client = join(root, "client.vx");
    await writeFile(owner, "class Point(val x: number)");
    await writeFile(client, 'import { Point } from "./point"\nval n = Point(1).x');
    const index = getProjectIndex([root]);
    index.enableFileWatching();
    const search = () => index.referenceCandidates(owner, "x", async () => {
      await index.upsertOpenDocument(client, "val x = 1");
      return {};
    });
    expect(await Promise.all([search(), search()])).toEqual([[owner], [owner]]);
    expect(index.getMetrics().referenceBuilds).toBe(3);
  });

  it("keeps a consumer behind a re-export outside the indexed roots", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-boundary-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const src = join(root, "src");
    await mkdir(src);
    const owner = join(src, "owner.vx");
    const client = join(src, "client.vx");
    await writeFile(owner, "class Point(val x: number)");
    await writeFile(join(root, "lib.vx"), 'export * from "./src/owner"');
    await writeFile(client, 'import { Point } from "../lib"\nval n = Point(1).x');
    const index = getProjectIndex([src]);
    index.enableFileWatching();
    expect((await index.referenceCandidates(owner, "x")).sort()).toEqual([client, owner]);
  });

  it("indexes complete names and reverse imports once, including cycles, drafts and watched replacements", async t => {
    const root = await mkdtemp(join(tmpdir(), "vexa-references-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = join(root, "point.vx");
    const bridge = join(root, "bridge.vx");
    const client = join(root, "client.vx");
    const forward = 'export * from "./point"\nexport * from "./client"';
    await writeFile(owner, "class Point(val x: number)");
    await writeFile(client, 'import { Point } from "./bridge"\nval n = Point(1)["x"]');
    await writeFile(join(root, "other.vx"), 'import { Point } from "./point"\nexport val extra = Point(1)');
    const index = getProjectIndex([root]);
    index.enableFileWatching();
    const search = async () => (await index.referenceCandidates(owner, "x")).sort();
    expect(await Promise.all([search(), search()])).toEqual([[owner], [owner]]);
    expect(index.getMetrics().referenceBuilds).toBe(3);
    await index.upsertOpenDocument(bridge, forward);
    expect(await search()).toEqual([client, owner]);
    expect(await search()).toEqual([client, owner]);
    expect(index.getMetrics().referenceBuilds).toBe(4);
    await index.upsertOpenDocument(bridge, 'export * from "./client"');
    expect(await search()).toEqual([owner]);
    await index.upsertOpenDocument(bridge, forward);
    expect(await search()).toEqual([client, owner]);
    index.clearOpenDocument(bridge);
    expect(await search()).toEqual([owner]);
    await writeFile(bridge, forward);
    index.invalidateFile(bridge);
    expect(await search()).toEqual([client, owner]);
    await writeFile(client, 'import { Point } from "./bridge"\nval extra = Point(1)');
    index.invalidateFile(client, false);
    expect(await search()).toEqual([owner]);
    expect(index.getMetrics().referenceBuilds).toBe(8);
    expect(index.getMetrics().analysisBuilds).toBe(0);
  });

  it("ranks shared package values across files using only indexed syntax", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-index-imports-"));
    const index = getProjectIndex([root]);
    for (const filename of ["a.vx", "b.vx"]) {
      await writeFile(join(root, filename), [
        'import { local } from "./lib"',
        'import { join } from "node:path"',
        'import { api as client } from "shared"',
        'import { api as other } from "shared"',
        'import type { Flags } from "types"',
        'import { type Name } from "names"',
        'import { second } from "another"'
      ].join("\n"));
    }
    await writeFile(join(root, "c.vx"), 'import { test } from "single"\nimport { api } from "shared"');
    await index.getSessionForFilePath(join(root, "a.vx"));
    expect(index.sharedPackageImports()).toEqual([]);
    await index.collectWorkspaceTopLevelDeclarations("");
    const before = index.getMetrics();
    const imports = index.sharedPackageImports();
    expect(imports.map(item => [item.packageName, item.names, item.count])).toEqual([
      ["shared", ["api"], 3],
      ["another", ["second"], 2]
    ]);
    expect(index.getMetrics()).toEqual(before);
    expect(index.getMetrics().analysisBuilds).toBe(0);
  });

  it("indexes syntax without checking every unopened file and shares a later analysis", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-index-types-"));
    const file = join(root, "first.vx");
    await writeFile(file, "class First", "utf8");
    const index = getProjectIndex([root]);
    expect(await index.collectWorkspaceTopLevelDeclarations("First")).toHaveLength(1);
    const session = await index.getSessionForFilePath(file);
    expect(index.getMetrics().analysisBuilds).toBe(0);
    expect(session?.analysis?.getIssues()).toEqual([]);
    expect(session?.analysis).toBe((await index.getSessionForFilePath(file))?.analysis);
    expect(index.getMetrics().analysisBuilds).toBe(1);
  });


  it("reads across directory branches in bounded batches without changing depth-first order", async () => {
    let active = 0;
    let peak = 0;
    let activeChildren = 0;
    let peakChildren = 0;
    const directories = Array.from({ length: 40 }, (_, i) => new VfsDirEntry(String(i), false, true));
    const file = new VfsDirEntry("item.vx", true, false);
    class Tree extends Vfs {
      override async readDir(path: string): Promise<VfsDirEntry[]> {
        active++;
        peak = Math.max(peak, active);
        const nested = path.endsWith("/child");
        if (nested) peakChildren = Math.max(peakChildren, ++activeChildren);
        await Promise.resolve();
        if (nested) activeChildren--;
        active--;
        if (path === "/root") return [file, ...directories];
        if (path === "/root/38") throw new Error("unreadable");
        if (path === "/root/39" || path === "/root/37") return [file, new VfsDirEntry("child", false, true)];
        return [file];
      }
    }
    const index = getProjectIndex(["/root"], new Tree());
    const files = await index.scanMyFiles();
    expect(files).toEqual([
      "/root/item.vx", "/root/39/item.vx", "/root/39/child/item.vx",
      "/root/37/item.vx", "/root/37/child/item.vx",
      ...directories.slice(0, 37).reverse().map(entry => "/root/" + entry.name + "/item.vx")
    ]);
    expect(peak > 1).toBe(true);
    expect(peakChildren).toBe(2);
    expect(peak).toBeLessThanOrEqual(16);
  });

  it("uses the workspace listing for file kinds and filters repeat searches before indexing", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-index-exports-"));
    const index = getProjectIndex([root]);
    index.enableFileWatching();
    const provider = join(root, "store.vx");
    const other = join(root, "other.vx");
    await writeFile(provider, "export fun Store.read(): int { return 1 }");
    await writeFile(other, "export class Other {}");
    const collect = () => index.collectWorkspaceTopLevelDeclarations("", "Store");
    const [first, concurrent] = await Promise.all([collect(), collect()]);
    expect(first.map(item => item.declaration.name)).toEqual(["read"]);
    expect(concurrent).toEqual(first);
    expect(index.getMetrics()).toMatchObject({ diskStatCalls: 0, diskReadCalls: 2, diskSessionBuilds: 1 });
    index.resetMetrics();
    expect(await collect()).toEqual(first);
    expect(index.getMetrics()).toMatchObject({ indexedDataRequests: 1, diskReadCalls: 0 });
    await writeFile(other, "export fun Store.write(): int { return 2 }");
    index.invalidateFile(other);
    expect((await collect()).map(item => item.declaration.name).sort()).toEqual(["read", "write"]);
    expect(index.getMetrics()).toMatchObject({ diskReadCalls: 1, diskStatCalls: 0 });
  });

  it("reuses watched workspace listings and invalidates on file or root changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-watch-index-"));
    const next = await mkdtemp(join(tmpdir(), "vexa-watch-root-"));
    const before = join(root, "first.vx");
    const after = join(root, "second.vx");
    const index = getProjectIndex([root]);
    expect(await index.scanMyFiles()).toEqual([]);
    await writeFile(before, "class First", "utf8");
    index.enableFileWatching();
    const [left, right] = await Promise.all([index.scanMyFiles(), index.scanMyFiles()]);
    left.length = 0;
    expect(right).toEqual([before]);
    await writeFile(after, "class Second", "utf8");
    expect(await index.scanMyFiles()).toEqual([before]);
    index.invalidateFile(after);
    expect((await index.scanMyFiles()).sort()).toEqual([before, after]);
    index.setSourceRoots([next]);
    expect(await index.scanMyFiles()).toEqual([]);
  });

  it("filters cached reference candidates without hiding edits or invalidated files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-reference-candidates-"));
    const index = getProjectIndex([root]);
    const file = join(root, "saved.vx");
    await writeFile(file, "class Unrelated");
    index.enableFileWatching();
    expect(await index.scanMyFiles("balance")).toEqual([file]);
    await index.getSessionForFilePath(file, "balance");
    expect(await index.scanMyFiles("balance")).toEqual([]);
    expect(await index.scanMyFiles()).toEqual([file]);
    const edit = index.upsertOpenDocument(file, "class Account { balance: number = 1 }");
    expect(await index.scanMyFiles("balance")).toEqual([file]);
    await edit;
    expect(await index.scanMyFiles("balance")).toEqual([file]);
    index.clearOpenDocument(file);
    expect(await index.scanMyFiles("balance")).toEqual([]);
    await writeFile(file, "class Account { balance: number = 2 }");
    index.invalidateFile(file);
    expect(await index.scanMyFiles("balance")).toEqual([file]);
    expect((await index.getSessionForFilePath(file, "balance"))?.ast).toBeTruthy();
    expect(index.getMetrics()).toMatchObject({ diskReadCalls: 2, diskSessionBuilds: 1 });
  });

  it("reloads the closed file without enumerating watched directories again", async () => {
    const root = join(tmpdir(), "vexa-watched-close");
    const path = join(root, "point.vx");
    let reads = 0;
    let source = "class Point";
    class Files extends Vfs {
      override async readDir() {
        reads++;
        return [new VfsDirEntry("point.vx", true, false)];
      }
      override async readFile() { return source; }
    }
    const index = getProjectIndex([root], new Files());
    index.enableFileWatching();
    await index.referenceCandidates(path, "Point");
    await index.upsertOpenDocument(path, "class Draft");
    source = "class Saved";
    index.clearOpenDocument(path, { reloadDisk: true });
    await index.referenceCandidates(path, "Saved");
    expect((await index.getSessionForFilePath(path))?.source).toBe(source);
    expect(reads).toBe(1);
  });

  it("includes unsaved workspace files while keeping the watched disk listing separate", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-open-index-"));
    const index = getProjectIndex([root]);
    const saved = join(root, "saved.vx");
    const fresh = join(root, "nested", "new.vx");
    await writeFile(saved, "class Saved");
    index.enableFileWatching();
    expect(await index.scanMyFiles()).toEqual([saved]);
    for (const file of [saved, join(root, "..", "outside.vx"), join(root, "file.ts"),
      join(root, ".hidden", "a.vx"), join(root, "node_modules", "pkg", "a.vx")]) {
      await index.upsertOpenDocument(file, "class Skipped");
    }
    const indexing = index.upsertOpenDocument(fresh, "class Fresh");
    expect(await index.scanMyFiles()).toEqual([saved, fresh]);
    await indexing;
    expect((await index.collectWorkspaceTopLevelDeclarations("Fresh")).map(item => item.filePath)).toEqual([fresh]);
    index.clearOpenDocument(fresh);
    expect(await index.scanMyFiles()).toEqual([saved]);
  });

  it("indexes top-level declarations and importer bindings across project files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-"));
    const fileA = join(root, "a.vx");
    const fileB = join(root, "b.vx");

    await writeFile(
      fileA,
      "class Point\ninterface Readable {}\ntype PointList = Point[]\nfun make(): Point { return new Point() }\n",
      "utf8"
    );
    await writeFile(fileB, "import { Point } from \"./a\"\nfun demo() { return new Point() }\n", "utf8");

    const index = getProjectIndex([root]);
    const declaration = await index.findTopLevelDeclaration(fileA, "Point");
    expect(declaration?.kind).toBe("class");
    const interfaceDeclaration = await index.findTopLevelDeclaration(fileA, "Readable");
    expect(interfaceDeclaration?.kind).toBe("interface");

    const typeAliasDeclaration = await index.findTopLevelDeclaration(fileA, "PointList");
    expect(typeAliasDeclaration?.kind).toBe("type");

    const importers = await index.findFilesImportingSymbol(fileA, "Point");
    expect(importers).toHaveLength(1);
    expect(importers[0]?.importerFilePath).toBe(fileB);
  });

  it("prefers open-document overrides for sessions and indexed declarations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-"));
    const file = join(root, "override.vx");
    await writeFile(file, "class Point\n", "utf8");

    const index = getProjectIndex([root]);
    expect(await index.findTopLevelDeclaration(file, "Point")).toBeTruthy();

    await index.upsertOpenDocument(file, "class UpdatedPoint\n");
    expect(await index.findTopLevelDeclaration(file, "UpdatedPoint")).toBeTruthy();
    expect(await index.findTopLevelDeclaration(file, "Point")).toBeFalsy();

    index.clearOpenDocument(file);
    expect(await index.findTopLevelDeclaration(file, "Point")).toBeTruthy();
  });

  it("does not rebuild an open-document session when the source is unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-open-cache-"));
    const file = join(root, "cached-open.vx");
    const source = "class CachedOpen\n";
    await writeFile(file, source, "utf8");

    const index = getProjectIndex([root]);
    await index.upsertOpenDocument(file, source);
    await index.upsertOpenDocument(file, source);

    expect(index.getMetrics().openSessionBuilds).toBeLessThanOrEqual(1);
  });

  it("serves the latest open syntax while its imports are still being indexed", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-pending-"));
    const file = join(root, "editing.vx");
    const index = getProjectIndex([root]);
    await index.upsertOpenDocument(file, "class OldName");
    const previous = await index.getSessionForFilePath(file);
    const pending = index.upsertOpenDocument(file, 'import { x } from "./dep"\nclass NewName');
    const current = await index.getSessionForFilePath(file);
    expect(current).not.toBe(previous);
    expect(await index.findTopLevelDeclaration(file, "NewName")).toBeTruthy();
    await pending;
    expect(await index.getSessionForFilePath(file)).toBe(current);
    expect(index.getMetrics().analysisBuilds).toBe(0);
  });

  it("keeps the original index when a pending edit is immediately undone", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-undo-"));
    const file = join(root, "fast-undo.vx");
    const index = getProjectIndex([root]);
    const original = "class Original\n";
    await index.upsertOpenDocument(file, original);
    const pending = index.upsertOpenDocument(file, "class Intermediate\n");
    await index.upsertOpenDocument(file, original);
    await pending;

    expect(await index.findTopLevelDeclaration(file, "Original")).toBeTruthy();
    expect(await index.findTopLevelDeclaration(file, "Intermediate")).toBeFalsy();
    expect(index.getMetrics().openSessionBuilds).toBe(2);
  });

  it("deduplicates concurrent builds for the same open document", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-open-pending-"));
    const file = join(root, "pending-open.vx");
    const source = "class PendingOpen\n";
    await writeFile(file, source, "utf8");
    const index = getProjectIndex([root]);

    await Promise.all([
      index.upsertOpenDocument(file, source),
      index.upsertOpenDocument(file, source),
      index.upsertOpenDocument(file, source)
    ]);

    expect(index.getMetrics().openSessionBuilds).toBeLessThanOrEqual(1);
    expect(index.getMetrics().pendingOpenSessionReuses).toBeGreaterThanOrEqual(1);
  });

  it("shares cold file reads across name probes and invalidates unparsed files on edit", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-index-candidates-"));
    const path = join(root, "value.vx");
    await writeFile(path, "class Unrelated {}");
    const index = getProjectIndex([root]);
    const [session, declarations] = await Promise.all([
      index.getSessionForFilePath(path, "Target"),
      index.getIndexedFileData(path, "Target")
    ]);
    expect(session).toBeNull();
    expect(declarations).toBeNull();
    expect(index.getMetrics()).toMatchObject({ diskReadCalls: 1, diskSessionBuilds: 0 });
    await index.upsertOpenDocument(path, "class Target {}");
    expect((await index.getIndexedFileData(path, "Target"))?.declarations[0]?.name).toBe("Target");
    index.clearOpenDocument(path);
    expect(await index.getSessionForFilePath(path, "Target")).toBeNull();
    await writeFile(path, "class Target {}");
    index.invalidateFile(path);
    expect((await index.getSessionForFilePath(path, "Target"))?.ast).toBeTruthy();
    expect((await index.getIndexedFileData(path, "Target"))?.declarations[0]?.name).toBe("Target");
    expect(index.getMetrics()).toMatchObject({ diskReadCalls: 2, diskSessionBuilds: 1 });
  });

  it("exposes reusable disk-session work without repeated filesystem probes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-project-index-metrics-"));
    const file = join(root, "cached.vx");
    await writeFile(file, "class Cached\n", "utf8");

    const index = getProjectIndex([root]);
    const [first, concurrent] = await Promise.all([
      index.getSessionForFilePath(file),
      index.getSessionForFilePath(file)
    ]);
    const warm = await index.getSessionForFilePath(file);

    expect(first === concurrent).toBe(true);
    expect(warm === first).toBe(true);
    expect(index.getMetrics()).toMatchObject({
      sessionRequests: 3,
      diskSessionCacheHits: 1,
      pendingDiskSessionReuses: 1,
      diskSessionCacheMisses: 1,
      diskStatCalls: 1,
      diskReadCalls: 1,
      diskSessionBuilds: 1
    });

    const missingFile = join(root, "missing.vx");
    const [missingFirst, missingConcurrent] = await Promise.all([
      index.getSessionForFilePath(missingFile),
      index.getSessionForFilePath(missingFile)
    ]);
    const missingWarm = await index.getSessionForFilePath(missingFile);
    expect(missingFirst).toBeNull();
    expect(missingConcurrent).toBeNull();
    expect(missingWarm).toBeNull();
    expect(index.getMetrics()).toMatchObject({
      sessionRequests: 6,
      diskSessionCacheHits: 2,
      pendingDiskSessionReuses: 2,
      diskSessionCacheMisses: 2,
      diskStatCalls: 2,
      diskReadCalls: 1,
      diskSessionBuilds: 1
    });

    index.invalidateFile(file);
    await index.getSessionForFilePath(file);
    expect(index.getMetrics()).toMatchObject({
      sessionRequests: 7,
      diskSessionCacheMisses: 3,
      diskStatCalls: 3,
      diskReadCalls: 2,
      diskSessionBuilds: 2
    });
  });

  it("reuses the project index for an empty root set", () => {
    const first = getProjectIndex([]);
    const second = getProjectIndex([]);

    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });
});
