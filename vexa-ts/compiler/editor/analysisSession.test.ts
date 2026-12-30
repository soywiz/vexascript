import { mock } from "node:test";
import { ExternalDeclarationIndex } from "compiler/analysis/declarationIndex";
import { describe, expect, it, join, mkdtemp, tmpdir, writeFile } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { parseFile } from "compiler/syntax/parser";
import { tokenizeReader } from "compiler/lexer/tokenizer";
import { TextDocument } from "vscode-languageserver-textdocument";
import { ensureDomProgram } from "compiler/runtime/domDeclarations";
import {
  type AnalysisSession,
  AnalysisSessionCache,
  buildAnalysisForSource,
  createAnalysisSession
} from "./analysisSession";
import type { ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { namedType } from "compiler/analysis/types";
import { sourceWithCursor } from "../test/sourceWithCursor";

describe("lsp analysis session", () => {
  it("reuses watched reference work on open and edits until an import changes", async () => {
    let runs = 0;
    const cache = new AnalysisSessionCache((_document, _base, progress) => {
      runs++;
      progress.dependencies?.add("/src/point.vx");
      return { externalDeclarations: [] };
    });
    const uri = "file:///src/use.vx";
    const source = 'import { Point } from "./point"\nval n = Point(1).x';
    const doc = (version: number, text = source) => TextDocument.create(uri, "vexa", version, text);
    const snapshot = await cache.analyzeClosedDocument(doc(0));
    expect(cache.peekForDocument(doc(1))).toBeUndefined();
    cache.adoptClosedDocument(doc(1, source + "0"), snapshot);
    expect(cache.peekForDocument(doc(1))).toBeUndefined();
    cache.adoptClosedDocument(doc(1), snapshot);
    expect(await cache.getForDocumentAsync(doc(1))).toBe(snapshot);
    const edited = await cache.getForDocumentAsync(doc(2, source.replace("1", "2")));
    expect(edited.source).toBe(source.replace("1", "2"));
    expect(cache.getMetrics()).toMatchObject({ externalCacheHits: 1, baseSessionBuilds: 0 });
    expect(await cache.getForDocumentAsync(doc(3))).toBe(snapshot);
    expect(cache.getMetrics().resolvedSessionBuilds).toBe(1);
    expect(runs).toBe(1);
    expect(cache.invalidateImporters("/src/point.vx", "file:///src/point.vx")).toEqual([uri]);
    expect(await cache.getForDocumentAsync(doc(4, edited.source))).not.toBe(edited);
    await cache.getForDocumentAsync(doc(5, source.replace("./point", "./other")));
    expect(runs).toBe(3);
  });

  it("builds analysis even when parser recovered from syntax errors", () => {
    const source = dedent`
      let = 1
      let ok = 1
      fun demo() {
        return ok
      }
      `;

    const analysis = buildAnalysisForSource(source);
    expect(analysis).not.toBeNull();
    expect(analysis?.getDefinitionAt(3, 9)?.symbol.name).toBe("ok");
  });

  it("returns null when source cannot be tokenized", () => {
    const analysis = buildAnalysisForSource("\"unterminated");
    expect(analysis).toBeNull();
  });

  it("captures parser errors while still exposing ast and semantic analysis", () => {
    const source = "let = 1\nlet ok = missing\n";
    const session = createAnalysisSession(source);

    expect(session.ast).not.toBeNull();
    expect(session.parserErrors.length).toBeGreaterThan(0);
    expect(session.analysis).not.toBeNull();
    expect(session.semanticIssues.some((issue) => issue.message.includes("'missing'"))).toBe(true);
    expect(session.analysis?.getIssues()).toEqual(session.semanticIssues);
    expect(session.tokenizeError).toBeNull();
  });

  it("accepts receiver-block shorthand through the VS Code analysis session", () => {
    const source = dedent`
      class Graphics {
        var! position: number
        circle(x: number, y: number, radius: number): Graphics { return this }
        fill(color: number): Graphics { return this }
        addTo(stage: unknown): void {}
      }
      val center = 1
      val stage: unknown = undefined
      val orb = Graphics(). {
        circle(0, 0, 28)
        fill(0x004e89)
        position = center
        addTo(stage)
      }
    `;
    const session = createAnalysisSession(source);

    expect(session.parserErrors).toEqual([]);
    expect(session.semanticIssues).toEqual([]);
  });

  it("keeps imported symbol details in the shared importedSymbols map", () => {
    const importedSymbols = new Map<string, ImportedSymbolResolution>([
      ["readFile", { type: namedType("ReadFileFn"), displayType: 'typeof import("node:fs").readFile' }],
      ["missing", { invalid: true }]
    ]);

    const session = createAnalysisSession('import { readFile, missing } from "node:fs"\n', { importedSymbols: importedSymbols });

    expect(session.importedSymbols.get("readFile")?.displayType).toBe('typeof import("node:fs").readFile');
    expect(session.importedSymbols.get("readFile")?.type).toEqual(namedType("ReadFileFn"));
    expect(session.invalidImportedBindings.has("missing")).toBe(true);
  });

  it("discards late imports when the document was closed during resolution", async () => {
    let calls = 0;
    const cache = new AnalysisSessionCache(async () => {
      calls++;
      return { externalDeclarations: [] };
    });
    const doc = TextDocument.create("file:///reopen.vx", "vexa", 1, 'import { x } from "./dep"');
    const pending = cache.getForDocumentAsync(doc);
    cache.delete(doc.uri);
    await pending;
    await cache.getForDocumentAsync(doc);
    expect(calls).toBe(2);
  });

  it("does not label a late analysis with a newer in-place document version", async () => {
    const cache = new AnalysisSessionCache(async () => ({ externalDeclarations: [] }));
    const doc = TextDocument.create("file:///changing.vx", "vexa", 1, "const n = 1");
    const first = cache.getForDocumentAsync(doc);
    TextDocument.update(doc, [{ text: 'const n: number = "broken"' }], 2);
    await first;
    expect(cache.peekForDocument(doc) === undefined).toBe(true);
    const current = await cache.getForDocumentAsync(doc);
    expect(current.semanticIssues.length).toBeGreaterThan(0);
  });

  it("reuses cached session for same uri+version and rebuilds on version change", () => {
    const cache = new AnalysisSessionCache();
    const uri = "file:///demo.vx";
    const docV1 = TextDocument.create(uri, "vexa", 1, "let a = 1\n");
    const docV2 = TextDocument.create(uri, "vexa", 2, "let a = 2\n");

    const sessionV1First = cache.getForDocument(docV1);
    const sessionV1Second = cache.getForDocument(docV1);
    const sessionV2 = cache.getForDocument(docV2);

    expect(sessionV1First).toBe(sessionV1Second);
    expect(sessionV2).not.toBe(sessionV1First);
    expect(cache.getMetrics()).toMatchObject({
      synchronousRequests: 3,
      asynchronousRequests: 0,
      sessionCacheHits: 1,
      sessionCacheMisses: 2,
      baseSessionBuilds: 2
    });

    cache.resetMetrics();
    expect(cache.getMetrics()).toMatchObject({
      synchronousRequests: 0,
      sessionCacheHits: 0,
      sessionCacheMisses: 0,
      baseSessionBuilds: 0
    });
  });

  it("reuses a cached session when only the document version changes", async () => {
    const cache = new AnalysisSessionCache();
    const uri = "file:///same-source.vx";
    const source = "let answer = 42\n";
    const docV1 = TextDocument.create(uri, "vexa", 1, source);
    const docV2 = TextDocument.create(uri, "vexa", 2, source);

    const sessionV1 = await cache.getForDocumentAsync(docV1);
    const sessionV2 = await cache.getForDocumentAsync(docV2);

    expect(sessionV2).toBe(sessionV1);
    expect(cache.getMetrics()).toMatchObject({
      asynchronousRequests: 2,
      sessionCacheHits: 1,
      sessionCacheMisses: 1,
      baseSessionBuilds: 1
    });
  });

  it("keeps shorthand class methods with explicit return types compatible with implemented interfaces", () => {
    const source = dedent`
      interface Shape {
        describe(): string
      }

      class Rectangle implements Shape {
        width: number
        height: number
        describe(): string => \`Rectangle(\${this.width}x\${this.height})\`
      }
    `;

    const session = createAnalysisSession(source);
    const messages = session.semanticIssues.map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("incorrectly implements interface"))
    ).toBe(false);
  });

  it("keeps shorthand class methods with inferred return types compatible with implemented interfaces", () => {
    const source = dedent`
      interface Shape {
        describe(): string
      }

      class Rectangle implements Shape {
        width: number
        height: number
        override describe() => \`Rectangle(\${this.width}x\${this.height})\`
      }
    `;

    const session = createAnalysisSession(source);
    const messages = session.semanticIssues.map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("keeps annotated array element access typed through LSP analysis", () => {
    const source = dedent`
      class Box(val values: number[] = [1, 2, 3]) {
        read(): number {
          let first = values[0]
          let second = this.values[1]
          return first * second
        }
      }
    `;

    const session = createAnalysisSession(source);

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(session.analysis?.getHoverAt(2, 8)?.contents).toContain("number");
    expect(session.analysis?.getHoverAt(3, 8)?.contents).toContain("number");
  });

  it("contextually types object literal arguments against unioned object overload branches", () => {
    const source = dedent`
      interface Abortable {
        signal?: string
      }

      fun readFile(options: ({ encoding: "utf-8" | "utf8" } & Abortable) | "utf-8" | "utf8") {}

      readFile({ encoding: "utf-8" })
    `;

    const session = createAnalysisSession(source);

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("keeps imported overload helpers available when imported function signatures reference local types", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-imported-overloads-"));
    const libPath = join(root, "lib.vx");
    const mainPath = join(root, "main.vx");

    await writeFile(
      libPath,
      dedent`
        interface Abortable {
          signal?: string
        }

        export fun readFile(
          path: string,
          options: ({ encoding?: null | undefined, flag?: number | string | undefined } & Abortable) | null
        ): string {
          return ""
        }

        export fun readFile(
          path: string,
          options: ({ encoding: "utf8" | "utf-8", flag?: number | string | undefined } & Abortable) | "utf8" | "utf-8"
        ): string {
          return ""
        }
      `,
      "utf8"
    );

    const source = dedent`
      import { readFile } from "./lib"

      await readFile("hello", { encoding: "utf-8" })
    `;
    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: `file://${mainPath}`,
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, importedSymbols: imported.importedSymbols });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("reports unknown contextual object literal properties against interface-shaped parameters", async () => {
    const source = dedent`
      interface InspectOptions {
        showHidden?: boolean
        depth?: number
      }

      fun formatWithOptions(inspectOptions: InspectOptions, format?: any, ...param: any[]): string => ""

      formatWithOptions({ a: 10 }, "%s", "test")
    `;
    const session = createAnalysisSession(source);
    const messages = session.semanticIssues.map((issue) => issue.message);

    expect(messages.some((message) =>
      message.includes("Object literal property 'a' does not exist in type 'InspectOptions'")
    )).toBe(true);
  });

  it("accepts properties in nested object literals contextually typed as an empty object shape", () => {
    const source = dedent`
      fun accept(input: { metadata: {} }): void {}

      accept({ metadata: { language: "vexa" } })
    `;
    const session = createAnalysisSession(source);

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("resolves extracted renderer option aliases from ambient system lists", () => {
    const ambientSource = dedent`
      declare interface System {
        extension: { name: string }
        defaultOptions?: any
      }

      declare interface ViewSystemOptions {
        width?: number
        height?: number
        antialias?: boolean
        resolution?: number
      }

      declare class ViewSystem {
        static extension: { name: "view" }
        static defaultOptions: ViewSystemOptions
      }

      declare interface TickerOptions {
        autoStart?: boolean
      }

      declare class TickerSystem {
        static extension: { name: "ticker" }
        static defaultOptions: TickerOptions
      }

      declare const SharedSystems: (typeof ViewSystem | typeof TickerSystem)[]

      type ExtractRendererOptions<T extends System[]> = UnionToIntersection<OptionsUnion<T>>

      declare interface SharedRendererOptions extends ExtractRendererOptions<typeof SharedSystems> {}
      declare function init(options?: Partial<SharedRendererOptions>): void
    `;
    const source = "init({ width: 480, height: 320, antialias: true, autoStart: true })\n";
    const ambientDeclarations = parseFile(tokenizeReader(ambientSource), { language: "typescript" }).body;
    const session = createAnalysisSession(source, { ambientDeclarations: ambientDeclarations });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("includes DOM ambient declarations from tsconfig lib entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vexa-lsp-dom-"));
    const filePath = join(dir, "main.vx");
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { lib: ["es2025", "dom"] } }), "utf8");
    const source = 'const root: HTMLElement = document.createElement("main")\n';
    await writeFile(filePath, source, "utf8");

    const cache = new AnalysisSessionCache(async () => ({
      externalDeclarations: [],
      importedSymbols: new Map(),
      ambientDeclarations: (await ensureDomProgram()).body
    }));
    const session = await cache.getForDocumentAsync(TextDocument.create(`file://${filePath}`, "vexa", 1, source));

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("contextually types arrow and brace Promise.then callbacks from DOM fetch results", async () => {
    const ambientDeclarations = (await ensureDomProgram()).body;
    const cursorSources = [
      sourceWithCursor('fetch("https://example.com").then(it^^^ => it.text())\n'),
      sourceWithCursor('fetch("https://example.com").then({ it^^^.text() })\n')
    ];

    for (const cursorSource of cursorSources) {
      const session = createAnalysisSession(cursorSource.source, { ambientDeclarations });
      expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
      expect(session.analysis?.getHoverAt(cursorSource.line, cursorSource.character)?.contents)
        .toContain("Response");
    }
  });

  it("retries a synchronous resolver failure instead of keeping a failed pending session", async () => {
    const doc = TextDocument.create("file:///retry.vx", "vexa", 1, "const n = 1");
    let attempts = 0;
    const cache = new AnalysisSessionCache(() => {
      if (++attempts === 1) throw new Error("temporary failure");
      return { externalDeclarations: [] };
    });
    await cache.getForDocumentAsync(doc);
    expect(cache.peekPendingForDocument(doc)).toBe(undefined);
    const resolved = await cache.getForDocumentAsync(doc);
    expect(attempts).toBe(2);
    expect(cache.peekForDocument(doc)).toBe(resolved);
  });

  it("shares the pending base analysis across synchronous readers and no-op edits", async () => {
    const cache = new AnalysisSessionCache(async () => ({ externalDeclarations: [] }));
    const doc = TextDocument.create("file:///burst.vx", "vexa", 1, "const n = 1");
    const base = cache.getForDocument(doc);
    expect(cache.getForDocument(doc)).toBe(base);
    TextDocument.update(doc, [{ text: doc.getText() }], 2);
    expect(cache.getForDocument(doc)).toBe(base);
    expect(await cache.getForDocumentAsync(doc)).toBe(base);
    expect(cache.getMetrics()).toMatchObject({
      baseSessionBuilds: 1, resolvedSessionBuilds: 1, pendingSessionReuses: 3, externalResolverRuns: 1
    });
  });

  it("getForDocumentAsync reuses its own in-flight resolution instead of duplicating work", async () => {
    const source = "let a = 1\n";
    const doc = TextDocument.create("file:///test.vx", "vexa", 1, source);
    let resolveCount = 0;

    const cache = new AnalysisSessionCache(async () => {
      resolveCount++;
      // Simulate async work
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { externalDeclarations: [], importedSymbols: new Map() };
    });

    const [s1, s2] = await Promise.all([
      cache.getForDocumentAsync(doc),
      cache.getForDocumentAsync(doc)
    ]);

    expect(s1).toBe(s2);
    expect(resolveCount).toBe(1);
    expect(cache.getMetrics()).toMatchObject({
      asynchronousRequests: 2,
      sessionCacheMisses: 1,
      pendingSessionReuses: 1,
      externalCacheMisses: 1,
      externalResolverRuns: 1,
      baseSessionBuilds: 1,
      resolvedSessionBuilds: 1
    });
  });

  it("reuses in-flight semantic work across no-op document version changes", async () => {
    const source = "let answer = 42\n";
    const uri = "file:///same-pending-source.vx";
    const docV1 = TextDocument.create(uri, "vexa", 1, source);
    const docV2 = TextDocument.create(uri, "vexa", 2, source);
    let releaseResolution: (() => void) | undefined;
    const resolutionGate = new Promise<void>((resolve) => {
      releaseResolution = resolve;
    });
    let resolveCount = 0;
    const cache = new AnalysisSessionCache(async () => {
      resolveCount += 1;
      await resolutionGate;
      return { externalDeclarations: [], importedSymbols: new Map() };
    });

    const sessionV1Promise = cache.getForDocumentAsync(docV1);
    const sessionV2Promise = cache.getForDocumentAsync(docV2);
    releaseResolution!();
    const [sessionV1, sessionV2] = await Promise.all([sessionV1Promise, sessionV2Promise]);

    expect(sessionV2).toBe(sessionV1);
    expect(resolveCount).toBe(1);
    expect(cache.getMetrics()).toMatchObject({
      asynchronousRequests: 2,
      sessionCacheMisses: 1,
      pendingSessionReuses: 1,
      baseSessionBuilds: 1,
      resolvedSessionBuilds: 1
    });
  });

  it("getForDocumentAsync reuses the in-flight resolution started by getForDocument", async () => {
    const source = "let a = 1\n";
    const doc = TextDocument.create("file:///test.vx", "vexa", 1, source);
    let resolveCount = 0;

    const cache = new AnalysisSessionCache(async () => {
      resolveCount++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { externalDeclarations: [], importedSymbols: new Map() };
    });

    cache.getForDocument(doc);
    const [s1, s2] = await Promise.all([
      cache.getForDocumentAsync(doc),
      cache.getForDocumentAsync(doc)
    ]);

    expect(s1).toBe(s2);
    expect(resolveCount).toBe(1);
  });

  it("analyzes one syntax tree for a cold request and parses once per subsequent edit", async () => {
    const doc = TextDocument.create("file:///api.ts", "typescript", 1, 'import { x } from "./dep"\nconst value = x');
    const seen: AnalysisSession[] = [];
    const cache = new AnalysisSessionCache((_, base) => {
      seen.push(base);
      return { externalDeclarations: createAnalysisSession("interface Dep { id: string }").ast!.body };
    });
    const first = await cache.getForDocumentAsync(doc);
    expect(first.ast).toBe(seen[0]?.ast);
    expect(first.analysis).not.toBe(seen[0]?.analysis);
    const edited = await cache.getForDocumentAsync(TextDocument.update(doc, [{ text: doc.getText() + "\n" }], 2));
    expect(edited.ast).not.toBe(first.ast);
    expect(await cache.getForDocumentAsync(doc)).toBe(edited);
    expect(cache.getMetrics()).toMatchObject({
      sourceParses: 2, baseSessionBuilds: 1, resolvedSessionBuilds: 2, externalResolverRuns: 1
    });
  });

  it("reuses resolved externals across document versions when imports are unchanged", async () => {
    const source1 = "let a = 1\n";
    const source2 = "let b = 2\n";
    const docV1 = TextDocument.create("file:///test.vx", "vexa", 1, source1);
    const docV2 = TextDocument.create("file:///test.vx", "vexa", 2, source2);

    let callCount = 0;
    const cache = new AnalysisSessionCache(async () => {
      callCount++;
      return { externalDeclarations: [], importedSymbols: new Map() };
    });

    // Establish a v1 session in the cache
    await cache.getForDocumentAsync(docV1);

    cache.resetMetrics();
    const sessionV2 = await cache.getForDocumentAsync(docV2);
    expect(sessionV2.ast?.body.length).toBeGreaterThan(0);
    expect(callCount).toBe(1);
    expect(cache.getMetrics()).toMatchObject({
      sessionCacheMisses: 1,
      externalCacheHits: 1,
      externalResolverRuns: 0,
      baseSessionBuilds: 0,
      resolvedSessionBuilds: 1
    });
  });

  it("shares the declaration index across local edits and discards it with the dependency graph", async () => {
    const uri = "file:///main.vx";
    let type = "string";
    const cache = new AnalysisSessionCache(async (_document, _session, progress) => {
      progress.dependencies?.add("/types.vx");
      const source = `interface Item { value: ${type} }`;
      return { externalDeclarations: parseFile(tokenizeReader(source)).body };
    });
    const read = (version: number) => cache.getForDocumentAsync(TextDocument.create(
      uri, "vexa", version, dedent`
        import { Item } from "./types"
        function read(item: Item): string { return item.value }
        const edit = ${version}
      `
    ));
    const add = mock.method(ExternalDeclarationIndex.prototype, "add");
    try {
      expect((await read(1)).semanticIssues).toEqual([]);
      expect((await read(2)).semanticIssues).toEqual([]);
      const indices = () => new Set(add.mock.calls.map(call => call.this));
      expect(indices().size).toBe(1);

      type = "number";
      expect(cache.invalidateImporters("/types.vx", "file:///types.vx")).toEqual([uri]);
      const updated = await read(3);
      expect(indices().size).toBe(2);
      expect(updated.semanticIssues.some(issue => issue.message.includes("number"))).toBe(true);
    } finally {
      add.mock.restore();
    }
  });

  it("reports self timings for the owned analysis-session build phases", async () => {
    const document = TextDocument.create("file:///profile.vx", "vexa", 1, "let answer = 42\n");
    const cache = new AnalysisSessionCache();
    const events: Array<{ build: string; phase: string; version: number; elapsedMs: number }> = [];
    cache.setProfileObserver((event) => events.push(event));

    await cache.getForDocumentAsync(document);

    expect(events.map((event) => `${event.build}:${event.phase}`)).toEqual([
      "base:binding",
      "base:type-checking",
      "base:total"
    ]);
    expect(events.every((event) => event.version === 1 && event.elapsedMs >= 0)).toBe(true);
  });

  it("refreshes external declarations when inline type imports change", async () => {
    const cache = new AnalysisSessionCache(async () => ({ externalDeclarations: [] }));
    const resolve = (version: number, type: string) => cache.getForDocumentAsync(
      TextDocument.create("file:///main.vx", "vexa", version, `interface Config { value: ${type} }`)
    );
    await resolve(1, 'import("one").Value');
    await resolve(2, 'import("two").Value');
    await resolve(3, 'import("two").Other');
    await resolve(4, 'string');
    expect(cache.getMetrics().externalResolverRuns).toBe(4);
  });

  it("resolves externals again when imports change between document versions", async () => {
    const uri = "file:///test.vx";
    const docV1 = TextDocument.create(uri, "vexa", 1, 'import { one } from "one"\none\n');
    const docV2 = TextDocument.create(uri, "vexa", 2, 'import { two } from "two"\ntwo\n');
    let callCount = 0;
    const cache = new AnalysisSessionCache(async () => {
      callCount++;
      return { externalDeclarations: [], importedSymbols: new Map() };
    });

    await cache.getForDocumentAsync(docV1);
    await cache.getForDocumentAsync(docV2);

    expect(callCount).toBe(2);
  });
});
