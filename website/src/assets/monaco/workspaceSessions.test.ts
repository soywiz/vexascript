import { describe, expect, it } from "compiler/test/expect";
import { createAnalysisSession } from "compiler/editor/analysisSession";
import { collectAllImportedDeclarations } from "compiler/editor/importedDeclarations";
import { resolveDefinitionWithLocalFallback, resolveMemberHoverAcrossFiles } from "compiler/editor/crossFileNavigation";
import { VEXA_DIAGNOSTIC_CODES } from "compiler/editor/diagnosticCodes";
import { ensureDomProgram } from "compiler/runtime/domDeclarations";
import { parseSource } from "compiler/parse";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  createFileEntry,
  createFolderEntry,
  pathToUri,
  type WorkspaceEntry,
} from "./workspace";
import {
  createCachedWorkspaceSessionResolver,
  createWorkspaceAnalysisResolver,
  createWorkspaceSymbolIndex,
  type VexaLanguageWorkerSnapshot,
} from "./workspaceSessions";
import { WorkspaceVfs } from "./workspaceVfs";
import { collectWorkspaceDiagnostics } from "./workspaceDiagnostics";

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1]! + sorted[middle]!) / 2;
  }
  return sorted[middle]!;
}

async function measureMedianMs(samples: number, run: () => Promise<void>): Promise<number> {
  const measurements: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const start = performance.now();
    await run();
    measurements.push(performance.now() - start);
  }
  return median(measurements);
}

function playgroundWorkspaceSources(): Map<string, string> {
  return new Map<string, string>([
    ["/src/main.vx", `
import { increment, LoggedProperty } from "./counter.vx"
import { Point } from "./point.vx"
import { TimeSpan, delay, seconds, milliseconds, operator+, operator/ } from "./time.vx"
import { drawCard, drawDot } from "./c2d.vx"

fun describe(point: Point): string {
  return \`(\${point.x}, \${point.y})\`
}

val cardOrigin = Point(36, 28)
val cardSize = Point(248, 116)
val pulseCenter = cardOrigin + Point(190, 58)
val pulseDelay = 1.seconds + 250.milliseconds

sync fun example() {
  val current = increment(41)
  console.log(current.toString())
  console.log(describe(pulseCenter))

  val app = document.querySelector("#app")!
  val canvas = document.createElement("canvas")
  canvas
    ..width = 320
    ..height = 180
  app.append(canvas)

  const c2d = canvas.getContext("2d")!. {
    fillStyle = "#f4f8fc"
    fillRect(0, 0, canvas.width, canvas.height)
    drawCard(cardOrigin, cardSize, "#8cb3d9", "VexaScript")
    drawDot(pulseCenter, 12, "#17324d")
  }

  let prop by LoggedProperty(10)
  prop++

  for (n in 0..<80) {
    c2d.drawDot(pulseCenter, 18 + n / 4.0, "#4d7ea8")
    c2d.drawDot(pulseCenter, 12 - n / 20.0, "#17324d")
    delay(pulseDelay / 100)
  }

  prop += 5

  console.log(TimeSpan(500.0).ms)
  console.log((pulseDelay + 500.milliseconds).ms)
}

example()
`.trim()],
    ["/src/c2d.vx", `
import { Point } from "./point.vx"

/// Renders a circle at [p] with [radius]
export fun CanvasRenderingContext2D.circle(p: Point, radius: number) {
  beginPath()
  arc(p.x, p.y, radius, 0, Math.PI * 2)
}

/// Renders current shape with a fill with [style]
export fun CanvasRenderingContext2D.fillWithStyle(style: string | CanvasGradient | CanvasPattern) {
  fillStyle = style
  fill()
}

export fun CanvasRenderingContext2D.drawCard(origin: Point, size: Point, fill: string, label: string) {
  fillStyle = fill
  fillRect(origin.x, origin.y, size.x, size.y)
  fillStyle = "#17324d"
  font = "bold 18px sans-serif"
  fillText(label, origin.x + 16, origin.y + 32)
}

export fun CanvasRenderingContext2D.drawDot(center: Point, radius: number, fill: string) {
  circle(center, radius)
  fillWithStyle(fill)
}
`.trim()],
    ["/src/counter.vx", `
export fun increment(value: int): int {
  return value + 1
}

export class LoggedProperty<T>(var current: T) {
  value: T {
    get => current
    set {
      console.log("changed value", current, "->", newValue)
      current = newValue
    }
  }
}
`.trim()],
    ["/src/point.vx", `
export class Point(val x: number, val y: number) {
  operator+() => this
  operator-() => Point(-x, -y)
  operator+(other: Point) => Point(x + other.x, y + other.y)
  operator-(other: Point) => Point(x - other.x, y - other.y)
  operator*(scale: number) => Point(x * scale, y * scale)
}
`.trim()],
    ["/src/time.vx", `
export class TimeSpan(val ms: number)

export val number.seconds => TimeSpan(this * 1000.0)
export val number.milliseconds => TimeSpan(this)

fun TimeSpan.operator+(other: TimeSpan): TimeSpan => TimeSpan(ms + other.ms)
fun TimeSpan.operator-(other: TimeSpan): TimeSpan => TimeSpan(ms - other.ms)
fun TimeSpan.operator*(scale: number): TimeSpan => TimeSpan(ms * scale)
fun TimeSpan.operator/(scale: number): TimeSpan => TimeSpan(ms / scale)

export fun delay(time: TimeSpan) {
  return new Promise { resolve, reject ->
    setTimeout(resolve, time.ms)
  }
}
`.trim()],
  ]);
}

function createWorkspaceEntries(files: Map<string, string>): WorkspaceEntry[] {
  return [
    createFolderEntry("/"),
    createFolderEntry("/src"),
    ...Array.from(files.entries(), ([path, content]) => createFileEntry(path, content)),
  ];
}

async function createPlaygroundHarness() {
  const files = playgroundWorkspaceSources();
  const entries = createWorkspaceEntries(files);
  const workspaceVfs = new WorkspaceVfs({
    getEntries: () => entries,
    readWorkspaceFile: (uri) => {
      const entry = entries.find((candidate) => candidate.kind === "file" && candidate.uri === uri);
      return entry?.kind === "file" ? entry.content : null;
    },
  });
  const ambientDeclarations = (await ensureDomProgram()).body;
  let workspaceRevision = 0;
  let sessionBuilds = 0;
  const getWorkspaceFileSource = (uri: string): string | null => {
    const entry = entries.find((candidate) => candidate.kind === "file" && candidate.uri === uri);
    return entry?.kind === "file" ? entry.content : null;
  };
  const getSessionForFilePath = createCachedWorkspaceSessionResolver({
    getAmbientDeclarations: async () => {
      sessionBuilds++;
      return ambientDeclarations;
    },
    getWorkspaceFileSource,
    getWorkspaceRevision: () => workspaceRevision,
    pathToUri,
  });

  const mainPath = "/src/main.vx";
  const mainUri = pathToUri(mainPath);
  const mainSource = files.get(mainPath)!;
  const mainAst = parseSource(mainSource).ast!;
  const resolverContext = {
    uri: mainUri,
    sourceRoots: [],
    vfs: workspaceVfs,
    getSessionForFilePath,
    getExportedSymbols: async () => [],
  };
  const lineIndex = mainSource.split("\n").findIndex((line) => line.includes('c2d.drawDot(pulseCenter, 18'));
  const character = mainSource.split("\n")[lineIndex]!.indexOf("drawDot") + 2;

  return {
    ambientDeclarations,
    character,
    entries,
    files,
    getSessionForFilePath,
    getWorkspaceFileSource,
    lineIndex,
    mainAst,
    mainPath,
    mainSource,
    resolverContext,
    sessionBuildCount: () => sessionBuilds,
    workspaceRevision: () => workspaceRevision,
    bumpWorkspaceRevision: () => {
      workspaceRevision++;
    },
  };
}

async function buildOptimizedPlaygroundSession(
  mainSource: string,
  mainAst: NonNullable<ReturnType<typeof parseSource>["ast"]>,
  ambientDeclarations: Awaited<ReturnType<typeof ensureDomProgram>>["body"],
  resolverContext: {
    uri: string;
    sourceRoots: string[];
    vfs: WorkspaceVfs;
    getSessionForFilePath(filePath: string): Promise<ReturnType<typeof createAnalysisSession> | null>;
    getExportedSymbols(): Promise<never[]>;
  },
) {
  const collected = await collectAllImportedDeclarations(mainAst, resolverContext);
  return createAnalysisSession(mainSource, { externalDeclarations: collected.externalDeclarations, ambientDeclarations, importedSymbols: collected.importedSymbols });
}

async function buildLegacyPlaygroundSession(
  mainSource: string,
  ambientDeclarations: Awaited<ReturnType<typeof ensureDomProgram>>["body"],
  resolverContext: {
    uri: string;
    sourceRoots: string[];
    vfs: WorkspaceVfs;
    getSessionForFilePath(filePath: string): Promise<ReturnType<typeof createAnalysisSession> | null>;
    getExportedSymbols(): Promise<never[]>;
  },
) {
  const baseSession = createAnalysisSession(mainSource, { ambientDeclarations: ambientDeclarations });
  const ast = baseSession.ast;
  if (!ast) {
    return createAnalysisSession(mainSource, { ambientDeclarations: ambientDeclarations });
  }
  const collected = await collectAllImportedDeclarations(ast, resolverContext);
  return createAnalysisSession(mainSource, { externalDeclarations: collected.externalDeclarations, importedSymbols: collected.importedSymbols, ambientDeclarations: ambientDeclarations });
}

describe("workspace document analysis", () => {
  const active = createFileEntry("/main.vx", 'import { item } from "lib"\nconst value = item');
  const dependency = createFileEntry("/lib.vx", "export const item = 1");
  const snapshot: VexaLanguageWorkerSnapshot = {
    uri: active.uri, path: active.path, version: 1, source: active.content,
    entries: [active, dependency], importMappings: { lib: dependency.path },
  };

  it("shares pending and completed requests and reuses imports across local edits", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    let calls = 0;
    const resolve = async () => {
      calls++;
      return { externalDeclarations: [] };
    };
    const [first, concurrent] = await Promise.all([
      analyze(snapshot, resolve), analyze(structuredClone(snapshot), resolve),
    ]);
    expect(first === concurrent).toBe(true);
    const repeated = await analyze({ ...snapshot, version: 2 }, resolve);
    expect(repeated === first).toBe(true);

    // Reopened models can reuse the same version with different text.
    const source = active.content + '\nconst age: number = "wrong"';
    const edited = await analyze({
      ...snapshot, version: 2, source, entries: [{ ...active, content: source }, dependency],
    }, resolve);
    expect(edited.semanticIssues.some(issue => issue.message.includes("number"))).toBe(true);
    expect(calls).toBe(1);
    await analyze({ ...snapshot, source: active.content.replace('"lib"', '"alt"') }, resolve);
    expect(calls).toBe(2);
  });

  it("refreshes parameter diagnostics when a playground directive changes without new imports", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    const body = "function inject(...args: any[]) {}\nclass Model { constructor(@inject id: number) {} }";
    const vfs = new WorkspaceVfs({ getEntries: () => [active], readWorkspaceFile: () => null });
    const errors = async (source: string) => {
      const session = await analyze({ ...snapshot, source }, async () => ({
        externalDeclarations: [], ...await vfs.decoratorOptions(active.path, source)
      }));
      return session.semanticIssues.map(issue => issue.message);
    };
    expect(await errors(body)).toEqual(["Parameter decorators require experimentalDecorators"]);
    expect(await errors("// @experimentalDecorators\n" + body)).toEqual([]);
    expect(await errors(body)).toEqual(["Parameter decorators require experimentalDecorators"]);
  });

  it("retries a failed snapshot instead of silently publishing incomplete analysis", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    let calls = 0;
    const resolve = async () => {
      if (++calls === 1) throw new Error("unavailable dependency");
      return { externalDeclarations: [] };
    };
    await expect(analyze(snapshot, resolve)).rejects.toThrow("unavailable dependency");
    const result = await analyze(snapshot, resolve);
    expect(result.ast?.body.length).toBe(2);
    expect(calls).toBe(2);
  });

  it("updates diagnostics when only a re-exported package declaration changes", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    const source = 'import { limit } from "limits"\nconst count: number = limit';
    const main = createFileEntry("/src/main.vx", source);
    const check = (type: string) => {
      const entries = [
        main,
        createFileEntry("/node_modules/limits/package.json", '{"types":"./index.d.ts"}'),
        createFileEntry("/node_modules/limits/index.d.ts", 'export { limit } from "./value";'),
        createFileEntry("/node_modules/limits/value.d.ts", `export declare const limit: ${type};`),
      ];
      const vfs = new WorkspaceVfs({
        getEntries: () => entries,
        readWorkspaceFile: uri => entries.find(entry => entry.uri === uri)?.content ?? null,
      });
      return analyze({ uri: main.uri, path: main.path, source, version: 1, entries }, async (_, session) =>
        collectAllImportedDeclarations(session.ast!, { uri: main.uri, sourceRoots: [], vfs }));
    };
    const mismatch = async (type: string) => (await check(type)).semanticIssues
      .some(issue => issue.message.includes("string") && issue.message.includes("number"));
    expect(await mismatch("number")).toBe(false);
    expect(await mismatch("string")).toBe(true);
    expect(await mismatch("number")).toBe(false);
  });

  it("isolates pending requests across a dependency change", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = analyze(snapshot, async () => {
      await gate;
      return { externalDeclarations: [] };
    });
    const changed = { ...snapshot, entries: [active] };
    const resolve = async () => ({ externalDeclarations: [] });
    const latest = await analyze(changed, resolve);
    release();
    expect((await first) === latest).toBe(false);
    expect((await analyze(changed, resolve)) === latest).toBe(true);
  });

  it("refreshes the same editor when workspace inputs change", async () => {
    const analyze = createWorkspaceAnalysisResolver();
    const moved = createFileEntry("/moved.vx", dependency.content);
    const globals = { ...snapshot, globalSymbols: { paths: ["/main.vx"] } };
    let calls = 0;
    const resolve = async () => {
      calls++;
      return { externalDeclarations: [] };
    };
    const inputs = [
      snapshot,
      { ...snapshot, entries: [active, { ...dependency, content: "export const item = 2" }] },
      { ...snapshot, entries: [active, moved] },
      { ...snapshot, entries: [active] },
      snapshot,
      { ...snapshot, importMappings: { lib: "/other.vx" } },
      snapshot,
      globals,
      { ...globals, source: active.content + "\nconst other = 1" },
      { ...snapshot, uri: moved.uri, path: moved.path },
    ];
    for (const input of inputs) await analyze(input, resolve);
    expect(calls).toBe(inputs.length);
  });
});

describe("workspace symbol index", () => {
  it("reuses unchanged symbols across snapshots and drops stale files, names and aliases", () => {
    const collect = createWorkspaceSymbolIndex();
    const runtime = createFileEntry("/runtime/lib.d.ts", "interface Lib {}", { readOnly: true });
    const module = createFileEntry("/lib.vx", "export const alpha = 1");
    const first = collect([runtime, module], { pkg: module.path });
    expect(first.map((symbol) => symbol.name)).toEqual(["Lib", "alpha"]);
    expect(first[1]?.importPath).toBe("pkg");

    const next = collect([{ ...runtime }, { ...module, content: "export const bravo = 2" }], {});
    expect(next[0]).toBe(first[0]);
    expect(next.map((symbol) => symbol.name)).toEqual(["Lib", "bravo"]);
    expect(next[1]?.importPath).toBe(undefined);

    const renamed = createFileEntry("/moved.vx", module.content);
    const moved = collect([renamed], { newPkg: renamed.path });
    expect(moved).toEqual([{ name: "alpha", kind: "variable", filePath: "/moved.vx", importPath: "newPkg" }]);
    expect(collect([renamed], {})[0]?.importPath).toBe(undefined);
    expect(collect([], {})).toEqual([]);
    expect(collect([runtime], {})[0]).not.toBe(first[0]);
  });

  it("preserves extension metadata and uses unsaved text for the active file", () => {
    const collect = createWorkspaceSymbolIndex();
    const module = createFileEntry("/library.vx", "export const old = 1");
    const current = { uri: module.uri, source: "export fun string.shout(): string { return this }" };
    expect(collect([module], {}, current)).toEqual([{
      name: "shout", kind: "function", filePath: module.path, receiverType: "string", memberKind: "method",
    }]);
    expect(collect([module], {})[0]?.name).toBe("old");
  });
});

describe("workspace session cache", () => {
  it("does not report imports used by receiver blocks or operator overloads as unused", async () => {
    const harness = await createPlaygroundHarness();
    const mainSession = await buildOptimizedPlaygroundSession(
      harness.mainSource,
      harness.mainAst,
      harness.ambientDeclarations,
      harness.resolverContext,
    );
    const document = TextDocument.create(harness.resolverContext.uri, "vexa", 1, harness.mainSource);

    const diagnostics = await collectWorkspaceDiagnostics(
      {
        uri: { toString: () => harness.resolverContext.uri },
        getValue: () => harness.mainSource,
        getPositionAt: (offset) => {
          const position = document.positionAt(offset);
          return { lineNumber: position.line + 1, column: position.character + 1 };
        },
      },
      mainSession,
      { getSessionForFilePath: harness.getSessionForFilePath },
    );
    const unusedImports = diagnostics
      .filter((diagnostic) => diagnostic.code === VEXA_DIAGNOSTIC_CODES.STYLE_UNUSED_IMPORT)
      .map((diagnostic) => diagnostic.message);

    expect(unusedImports).toEqual([]);
  });

  it("reuses imported workspace sessions across repeated hover and definition requests", async () => {
    const harness = await createPlaygroundHarness();
    const mainSession = await buildOptimizedPlaygroundSession(
      harness.mainSource,
      harness.mainAst,
      harness.ambientDeclarations,
      harness.resolverContext,
    );

    const hover1 = await resolveMemberHoverAcrossFiles({
      line: harness.lineIndex,
      character: harness.character,
      session: mainSession,
      ...harness.resolverContext,
    });
    const definition1 = await resolveDefinitionWithLocalFallback({
      line: harness.lineIndex,
      character: harness.character,
      session: mainSession,
      ...harness.resolverContext,
    });
    const hover2 = await resolveMemberHoverAcrossFiles({
      line: harness.lineIndex,
      character: harness.character,
      session: mainSession,
      ...harness.resolverContext,
    });
    const definition2 = await resolveDefinitionWithLocalFallback({
      line: harness.lineIndex,
      character: harness.character,
      session: mainSession,
      ...harness.resolverContext,
    });

    expect(hover1).not.toBeNull();
    expect(hover2).not.toBeNull();
    expect((hover1?.contents as { value?: string } | undefined)?.value).toContain("drawDot");
    expect(definition1?.uri).toBe("file:///src/c2d.vx");
    expect(definition2?.uri).toBe("file:///src/c2d.vx");
    expect(harness.sessionBuildCount()).toBeLessThanOrEqual(harness.files.size);

    harness.bumpWorkspaceRevision();
  });

  it("invalidates cached sessions when the workspace revision changes", async () => {
    const files = new Map<string, string>([
      ["/src/example.vx", "const value = 1"],
    ]);
    const entries = createWorkspaceEntries(files);
    const getWorkspaceFileSource = (uri: string): string | null => {
      const entry = entries.find((candidate) => candidate.kind === "file" && candidate.uri === uri);
      return entry?.kind === "file" ? entry.content : null;
    };

    let workspaceRevision = 0;
    let sessionBuilds = 0;
    const getSessionForFilePath = createCachedWorkspaceSessionResolver({
      getAmbientDeclarations: async () => {
        sessionBuilds++;
        return [];
      },
      getWorkspaceFileSource,
      getWorkspaceRevision: () => workspaceRevision,
      pathToUri,
    });

    const first = await getSessionForFilePath("/src/example.vx");
    const second = await getSessionForFilePath("/src/example.vx");
    workspaceRevision++;
    const third = await getSessionForFilePath("/src/example.vx");

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(third).not.toBeNull();
    expect(third).not.toBe(first);
    expect(sessionBuilds).toBe(2);
  });

  it("keeps the optimized playground path measurably below the legacy cold path", async () => {
    const optimizedSamples: number[] = [];
    const legacySamples: number[] = [];
    const coldResolverSamples: number[] = [];
    const warmResolverSamples: number[] = [];

    for (let index = 0; index < 5; index += 1) {
      const harness = await createPlaygroundHarness();
      legacySamples.push(await measureMedianMs(3, async () => {
        await buildLegacyPlaygroundSession(
          harness.mainSource,
          harness.ambientDeclarations,
          harness.resolverContext,
        );
      }));
      optimizedSamples.push(await measureMedianMs(3, async () => {
        await buildOptimizedPlaygroundSession(
          harness.mainSource,
          harness.mainAst,
          harness.ambientDeclarations,
          harness.resolverContext,
        );
      }));

      coldResolverSamples.push(await measureMedianMs(3, async () => {
        const importedSession = await harness.getSessionForFilePath("/src/c2d.vx");
        expect(importedSession).not.toBeNull();
      }));
      const buildsAfterColdResolve = harness.sessionBuildCount();
      await harness.getSessionForFilePath("/src/c2d.vx");
      warmResolverSamples.push(await measureMedianMs(3, async () => {
        const importedSession = await harness.getSessionForFilePath("/src/c2d.vx");
        expect(importedSession).not.toBeNull();
      }));
      expect(harness.sessionBuildCount()).toBe(buildsAfterColdResolve);
    }

    const legacyMedianMs = median(legacySamples);
    const optimizedMedianMs = median(optimizedSamples);
    const coldResolverMedianMs = median(coldResolverSamples);
    const warmResolverMedianMs = median(warmResolverSamples);

    console.log(
      `playground latency benchmark legacy=${legacyMedianMs.toFixed(3)}ms optimized=${optimizedMedianMs.toFixed(3)}ms coldResolver=${coldResolverMedianMs.toFixed(3)}ms warmResolver=${warmResolverMedianMs.toFixed(3)}ms`,
    );

    expect(optimizedMedianMs).toBeLessThan(legacyMedianMs);
  });
});
