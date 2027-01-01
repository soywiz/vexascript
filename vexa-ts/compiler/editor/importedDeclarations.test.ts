import { ExportStatement, FunctionStatement, NodeKind } from "compiler/syntax/ast";
import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { getNodeModuleTypingsForImportNames } from "compiler/modulegraph/packageTypes";
import { createAnalysisSession } from "./analysisSession";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { parseSource } from "compiler/parse";
import type { Statement } from "compiler/syntax/ast";
import { AnalysisTypeKind, typeToString } from "compiler/analysis/types";
import { readFile, rm } from "node:fs/promises";

function parseAmbientModule(src: string, moduleName: string): Statement[] {
  // Parse `declare module "<name>" { ... }` and return the body statements
  const result = parseSource(src, { language: "typescript" });
  const ns = result.ast?.body?.find(
    (s) => s.kind === NodeKind.NamespaceStatement && (s as { externalModuleName?: { value: string } }).externalModuleName?.value === moduleName
  ) as { body?: { body?: Statement[] } } | undefined;
  return ns?.body?.body ?? [];
}

describe("collectAllImportedDeclarations — ambient module type resolution", () => {
  it("resolves a callable's parameter alias in its own declaration file", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-umd-alias-"));
    try {
      for (const [name, declarations] of Object.entries({
        api: `export as namespace Api;
export const render: Renderer;
export type Destination = number;
export interface Renderer { (value: Destination | null): void; }`,
        other: "export type Destination = string; export declare function run(): void;"
      })) {
        const pkg = join(root, "node_modules", name);
        await mkdir(pkg, { recursive: true });
        await writeFile(join(pkg, "package.json"), JSON.stringify({ types: "index.d.ts" }));
        await writeFile(join(pkg, "index.d.ts"), declarations);
      }
      const source = 'import lib from "api"\nimport other from "other"\nlib.render(1)\nlib.render("bad")';
      const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
        uri: pathToFileURL(join(root, "consumer.vx")).href
      });
      const session = createAnalysisSession(source, imported);
      expect(session.semanticIssues.map(issue => issue.message)).toEqual([
        "Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number | null'",
        "Nested type mismatch: expression 'bad' is 'string' but expected 'number | null'"
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses only the UMD module's public members for a synthetic default import", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-umd-"));
    try {
      const pkg = join(root, "node_modules", "pkg");
      await mkdir(pkg, { recursive: true });
      await writeFile(join(pkg, "package.json"), JSON.stringify({ types: "index.d.ts" }));
      await writeFile(join(pkg, "index.d.ts"), [
        "export as namespace Api;",
        "export declare function render(): void;",
        "declare function hidden(): void;"
      ].join("\n"));
      const source = 'import lib from "pkg"\nlib.render()\nlib.hidden()';
      const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
        uri: pathToFileURL(join(root, "consumer.vx")).href
      });
      const session = createAnalysisSession(source, {
        externalDeclarations: imported.externalDeclarations, importedSymbols: imported.importedSymbols
      });
      expect(session.semanticIssues.map(issue => issue.message)).toEqual([
        "Property 'hidden' does not exist on type '{ render: () => void }'"
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shares the selected package export across local aliases", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-types-"));
    const pkg = join(root, "node_modules", "pkg");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ types: "index.d.ts" }));
    await writeFile(join(pkg, "index.d.ts"), "export function make(value: string): number;");
    async function read(name: string) {
      const ast = parseSource(`import { make as ${name} } from "pkg"`, {}).ast!;
      const result = await collectAllImportedDeclarations(ast, {
        uri: pathToFileURL(join(root, name + ".vx")).toString()
      });
      return result.importedSymbols.get(name)!;
    }
    const first = await read("one");
    const second = await read("two");
    expect(first.type).toBeDefined();
    expect(second.type).toBe(first.type);
    expect(second.displayType).toBe(first.displayType);
    expect(second.declarationOrigin?.filePath).toBe(join(pkg, "index.d.ts"));
  });

  it("only walks type query dependencies for selected package declarations", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-dependencies-"));
    const pkg = join(root, "node_modules", "pkg");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ types: "index.d.ts" }));
    await writeFile(join(pkg, "index.d.ts"), [
      "export interface Selected { id: number }",
      "export function unused(): string;"
    ].join("\n"));
    const file = join(root, "main.vx");
    const typings = await getNodeModuleTypingsForImportNames(file, "pkg", new Set(["Selected"]));
    const unused = (typings!.declarations[1] as ExportStatement).declaration as FunctionStatement;
    const result = unused.returnType;
    let reads = 0;
    Object.defineProperty(unused, "returnType", { get() { reads++; return result; } });
    const ast = parseSource('import { Selected } from "pkg"', {}).ast!;
    const imported = await collectAllImportedDeclarations(ast, { uri: pathToFileURL(file).toString() });
    expect(imported.importedSymbols.has("Selected")).toBe(true);
    expect(reads).toBe(0);
  });

  it("follows named re-exports selectively, including mixed direct imports and cycles", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-forward-"));
    const api = join(root, "api.vx");
    const dir = join(root, "lib");
    await mkdir(dir);
    await writeFile(api, "export interface Account { name: string }");
    await writeFile(join(dir, "index.vx"), [
      'export { Account as Profile } from "../api.vx"',
      'export { Unused } from "../unused.vx"',
      'export { Circular } from "./cycle.vx"',
      'export interface Direct { id: number }'
    ].join("\n"));
    await writeFile(join(root, "unused.vx"), "export interface Unused {}");
    await writeFile(join(dir, "cycle.vx"), 'export { Circular } from "./index.vx"');
    const ast = parseSource([
      'import { Account } from "./api.vx"',
      'import { Profile as User, Direct, Circular } from "./lib/index.vx"'
    ].join("\n")).ast!;
    const dependencies = new Set<string>();
    const result = await collectAllImportedDeclarations(ast, {
      uri: pathToFileURL(join(root, "main.vx")).href,
      progress: { dependencies }
    });
    expect(result.importedSymbols.get("User")?.declarationOrigin?.filePath).toBe(api);
    expect(result.importedSymbols.get("Direct")?.declarationOrigin?.filePath).toBe(join(dir, "index.vx"));
    expect([...result.invalidImportedBindings]).toEqual(["Circular"]);
    expect(dependencies.has(join(root, "unused.vx"))).toBe(false);
  });

  it("tracks missing import candidates so new editor buffers invalidate their consumers", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-missing-"));
    await writeFile(join(root, "saved.vx"), "export interface Saved {}");
    const ast = parseSource([
      'import { Fresh } from "./fresh"',
      'import { Saved } from "./saved"'
    ].join("\n")).ast!;
    const dependencies = new Set<string>();
    await collectAllImportedDeclarations(ast, {
      uri: pathToFileURL(join(root, "main.vx")).href,
      progress: { dependencies }
    });
    expect(dependencies.has(join(root, "fresh.vx"))).toBe(true);
    expect(dependencies.has(join(root, "saved.vx"))).toBe(true);
    expect(dependencies.has(join(root, "saved.ts"))).toBe(false);
  });

  it("reuses the open provider analysis and still records its transitive dependencies", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-open-"));
    const provider = join(root, "provider.vx");
    const dep = join(root, "dep.vx");
    await writeFile(dep, "export class Point");
    await writeFile(provider, "export val size = 0");
    const session = createAnalysisSession('import { Point } from "./dep"\nexport val size: string = "wide"');
    const source = 'import { size } from "./provider"';
    const dependencies = new Set<string>();
    const workCounters = { importedAnalysisBuilds: 0, importedAnalysisCacheHits: 0 };
    const imported = await collectAllImportedDeclarations(parseSource(source).ast!, {
      uri: pathToFileURL(join(root, "main.vx")).href,
      sourceRoots: [root],
      getResolvedSession: path => path === provider ? session : undefined,
      progress: { dependencies },
      workCounters
    });
    expect(typeToString(imported.importedSymbols.get("size")!.type!)).toBe("string");
    expect(dependencies.has(dep)).toBe(true);
    expect(workCounters.importedAnalysisCacheHits).toBe(1);
    expect(workCounters.importedAnalysisBuilds).toBe(1);
  });

  it("reuses resolved analyses for shared local dependencies", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-import-analysis-cache-"));
    const sharedFile = join(root, "shared.vx");
    const leftFile = join(root, "left.vx");
    const rightFile = join(root, "right.vx");
    const mainFile = join(root, "main.vx");
    await writeFile(sharedFile, "export class Shared\n", "utf8");
    await writeFile(leftFile, 'import { Shared } from "./shared"\nexport fun left(): Shared { return Shared() }\n', "utf8");
    await writeFile(rightFile, 'import { Shared } from "./shared"\nexport fun right(): Shared { return Shared() }\n', "utf8");
    const source = 'import { left } from "./left"\nimport { right } from "./right"\nleft()\nright()\n';
    await writeFile(mainFile, source, "utf8");
    const importedAnalysisCache = new Map();
    const workCounters = { importedAnalysisBuilds: 0, importedAnalysisCacheHits: 0 };

    const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
      uri: pathToFileURL(mainFile).toString(),
      sourceRoots: [root],
      importedAnalysisCache,
      workCounters
    });

    expect(imported.importedSymbols.has("left")).toBe(true);
    expect(imported.importedSymbols.has("right")).toBe(true);
    expect(importedAnalysisCache.size).toBe(3);
    expect(workCounters.importedAnalysisBuilds).toBeLessThanOrEqual(3);
    expect(workCounters.importedAnalysisCacheHits).toBeGreaterThanOrEqual(1);
  });

  it("infers the shape of a local JSON default import", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-json-import-types-"));
    const jsonFile = join(root, "data.json");
    const consumerFile = join(root, "main.vx");
    await writeFile(jsonFile, JSON.stringify({ title: "ready", count: 3, enabled: true }), "utf8");

    const source = 'import data from "./data.json"\ndata.title\n';
    const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root]
    });

    expect(imported.invalidImportedBindings.has("data")).toBe(false);
    expect(typeToString(imported.importedSymbols.get("data")!.type!)).toBe(
      "{ title: string, count: number, enabled: boolean }"
    );
  });

  it("distinguishes JSON keys, aliases, mixed arrays and an explicit text view", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-json-views-"));
    await writeFile(join(root, "data.json"), '{"label":"ok","ids":[1,"two"]}', "utf8");
    const source = 'import { label as title, ids, missing } from "./data.json"\nimport raw from "./data.json?text"';
    const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
      uri: pathToFileURL(join(root, "main.vx")).toString(),
      sourceRoots: [root]
    });
    expect([...imported.invalidImportedBindings]).toEqual(["missing"]);
    expect(["title", "ids", "raw"].map(name => typeToString(imported.importedSymbols.get(name)!.type!)))
      .toEqual(["string", "(number | string)[]", "string"]);
  });

  it("types a local text default import as string", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-text-import-types-"));
    const textFile = join(root, "message.txt");
    const consumerFile = join(root, "main.vx");
    await writeFile(textFile, "hello from text", "utf8");

    const source = 'import message from "./message.txt?text"\nimport type typedMessage from "./message.txt"\nmessage.trim()\ntypedMessage\n';
    const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root]
    });

    expect(imported.invalidImportedBindings.has("message")).toBe(false);
    expect(typeToString(imported.importedSymbols.get("message")!.type!)).toBe("string");
    expect(imported.invalidImportedBindings.has("typedMessage")).toBe(false);
    expect(typeToString(imported.importedSymbols.get("typedMessage")!.type!)).toBe("string");
  });

  it("resolves named import type from direct export function in ambient module", async () => {
    const decls = parseAmbientModule(
      `declare module "myfs" {\n  export function readFile(path: string): string;\n}\n`,
      "myfs"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([["myfs", decls]]);

    const src = `import { readFile } from "myfs"`;
    const ast = parseSource(src, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.has("readFile")).toBe(true);
    const type = importedSymbols.get("readFile")!.type!;
    expect(type.kind).toBe(AnalysisTypeKind.Function);
  });

  it("resolves named import type from interface member via export= pattern (node:path style)", async () => {
    const nodePathDecls = parseAmbientModule(
      `declare module "node:mypath" { export = mypath; }`,
      "node:mypath"
    );
    const mypathDecls = parseAmbientModule(
      `declare module "mypath" {
  namespace mypath {
    interface PathUtils {
      join(...paths: string[]): string;
    }
  }
  const mypath: mypath.PathUtils;
  export = mypath;
}`,
      "mypath"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:mypath", nodePathDecls],
      ["mypath", mypathDecls]
    ]);

    const src = `import { join } from "node:mypath"`;
    const ast = parseSource(src, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.has("join")).toBe(true);
    const joinType = importedSymbols.get("join")!.type!;
    expect(joinType.kind).toBe(AnalysisTypeKind.Function);
    // Pin the display path through the `export =` interface-member traversal so
    // the shared member-search generator keeps both type and display in sync.
    expect(importedSymbols.get("join")!.displayType).toBe("(...paths: string[]) => string");
  });

  it("resolves aliased named import (import { fn as alias })", async () => {
    const decls = parseAmbientModule(
      `declare module "simplepkg" {\n  export function doThing(x: string): void;\n}\n`,
      "simplepkg"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([["simplepkg", decls]]);

    const src = `import { doThing as myThing } from "simplepkg"`;
    const ast = parseSource(src, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.has("myThing")).toBe(true);
    expect(importedSymbols.has("doThing")).toBe(false);
  });

  it("strips node: prefix and resolves from base module when node:X module only has re-export stub", async () => {
    const nodeDecls = parseAmbientModule(
      `declare module "node:simplepkg" { export = simplepkg; }`,
      "node:simplepkg"
    );
    const baseDecls = parseAmbientModule(
      `declare module "simplepkg" {\n  export function process(x: string): number;\n}\n`,
      "simplepkg"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:simplepkg", nodeDecls],
      ["simplepkg", baseDecls]
    ]);

    const src = `import { process } from "node:simplepkg"`;
    const ast = parseSource(src, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.has("process")).toBe(true);
    expect(importedSymbols.get("process")!.type!.kind).toBe(AnalysisTypeKind.Function);
  });

  it("preserves ambient function overloads for named imports", async () => {
    const fsDecls = parseAmbientModule(
      `declare module "node:fs" {
        export class Buffer {}
        export class URL {}
        export type PathLike = string | Buffer | URL;
      }`,
      "node:fs"
    );
    const fsPromisesDecls = parseAmbientModule(
      `declare module "fs/promises" {
        import { PathLike } from "node:fs";
        export interface FileHandle {}
        export function readFile(path: PathLike | FileHandle): Promise<Buffer>;
        export function readFile(path: PathLike | FileHandle, options: { encoding: string }): Promise<string>;
      }`,
      "fs/promises"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:fs", fsDecls],
      ["fs/promises", fsPromisesDecls]
    ]);

    const ast = parseSource(`import { readFile } from "fs/promises"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.get("readFile")?.type?.kind).toBe(AnalysisTypeKind.Union);
    expect(typeToString(importedSymbols.get("readFile")!.type!)).toContain("(path: string | Buffer | URL | object) => Promise<Buffer>");
    expect(typeToString(importedSymbols.get("readFile")!.type!)).toContain("(path: string | Buffer | URL | object, options: { encoding: string }) => Promise<string>");
  });

  it("selects an ambient overload for a trailing closure after positional arguments", async () => {
    const testDeclarations = parseAmbientModule(
      `declare module "node:test" {
        function test(name?: string, fn?: TestFn): Promise<void>;
        function test(name?: string, options?: TestOptions, fn?: TestFn): Promise<void>;
        function test(options?: TestOptions, fn?: TestFn): Promise<void>;
        function test(fn?: TestFn): Promise<void>;
        namespace test {
          export { test };
        }
        namespace test {
          type TestFn = (context: TestContext, done: (result?: any) => void) => void | Promise<void>;
          interface TestContext {}
          interface TestOptions {}
        }
      }`,
      "node:test"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:test", testDeclarations]
    ]);
    const source = `import { test } from "node:test"

test("supports trailing closures") {
}`;
    const ast = parseSource(source, {}).ast!;
    const collected = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: collected.externalDeclarations,
      importedSymbols: collected.importedSymbols
    });

    expect(collected.importedSymbols.get("test")?.type?.kind).toBe(AnalysisTypeKind.Union);
    expect(session.analysis?.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves an ambient type reference through a renamed named import", async () => {
    const fsDecls = parseAmbientModule(
      `declare module "node:fs" {
        export class Buffer {}
        export type PathLike = string | Buffer;
      }`,
      "node:fs"
    );
    const fsPromisesDecls = parseAmbientModule(
      `declare module "fs/promises" {
        import { PathLike as P } from "node:fs";
        export function readFile(path: P): Promise<Buffer>;
      }`,
      "fs/promises"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:fs", fsDecls],
      ["fs/promises", fsPromisesDecls]
    ]);

    const ast = parseSource(`import { readFile } from "fs/promises"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    // The local alias `P` must resolve to the exported `PathLike` type, proving
    // the shared import-binding finder preserves exported-vs-local naming.
    expect(typeToString(importedSymbols.get("readFile")!.type!)).toContain("(path: string | Buffer) => Promise<Buffer>");
  });

  it("resolves renamed types through cyclic ambient export stars", async () => {
    const declarations = {
      values: "export type LookupKey = number | string",
      bridge: 'export * from "loop"; export * from "values"',
      loop: 'export * from "bridge"',
      facade: 'export type { LookupKey as Key } from "bridge"',
      api: 'import { Key } from "facade"; export function read(key: Key): string'
    };
    const ambientModuleDeclarations = new Map(Object.entries(declarations).map(([name, body]) =>
      [name, parseAmbientModule(`declare module "${name}" { ${body} }`, name)]
    ));
    const source = 'import { read } from "api"\nread("yes")\nread(1)\nread(false)';
    const imported = await collectAllImportedDeclarations(parseSource(source, {}).ast!, {
      uri: "file:///tmp/main.vx", sourceRoots: [], ambientModuleDeclarations
    });
    expect(typeToString(imported.importedSymbols.get("read")!.type!)).toBe("(key: number | string) => string");
    const session = createAnalysisSession(source, imported);
    expect(session.semanticIssues.map(issue => issue.message)).toEqual([
      "Argument 1 of type 'boolean' is not assignable to parameter 'key' of type 'number | string'",
      "Nested type mismatch: expression 'false' is 'boolean' but expected 'number | string'"
    ]);
  });

  it("resolves a namespace-qualified ambient type through a namespace import", async () => {
    const modelsDecls = parseAmbientModule(
      `declare module "models" {
        export interface User { id: string; }
      }`,
      "models"
    );
    const appDecls = parseAmbientModule(
      `declare module "app" {
        import * as Models from "models";
        export function load(): Models.User;
      }`,
      "app"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["models", modelsDecls],
      ["app", appDecls]
    ]);

    const ast = parseSource(`import { load } from "app"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    // `Models.User` must resolve through the `import * as Models` namespace
    // binding, proving the shared import enumeration drives qualified lookup.
    expect(typeToString(importedSymbols.get("load")!.type!)).toContain("() => { id: string }");
  });

  it("expands ambient object and interface types inside overload parameters", async () => {
    const fsDecls = parseAmbientModule(
      `declare module "node:fs" {
        export class Buffer {}
        export class URL {}
        export type PathLike = string | Buffer | URL;
        export type OpenMode = string;
      }`,
      "node:fs"
    );
    const eventsDecls = parseAmbientModule(
      `declare module "node:events" {
        export interface Abortable {
          signal?: AbortSignal;
        }
        export interface AbortSignal {}
      }`,
      "node:events"
    );
    const fsPromisesDecls = parseAmbientModule(
      `declare module "fs/promises" {
        import { Abortable } from "node:events";
        import { OpenMode, PathLike } from "node:fs";
        export interface FileHandle {}
        export function readFile(
          path: PathLike | FileHandle,
          options: ({ encoding?: null | undefined, flag?: OpenMode | undefined } & Abortable) | null,
        ): Promise<Buffer>;
        export function readFile(
          path: PathLike | FileHandle,
          options: ({ encoding: string, flag?: OpenMode | undefined } & Abortable) | string,
        ): Promise<string>;
      }`,
      "fs/promises"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:fs", fsDecls],
      ["node:events", eventsDecls],
      ["fs/promises", fsPromisesDecls]
    ]);

    const ast = parseSource(`import { readFile } from "fs/promises"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    const rendered = typeToString(importedSymbols.get("readFile")!.type!);
    expect(rendered).toContain("{ encoding: string");
    expect(rendered).toContain("flag: string?");
    expect(rendered).toContain("{ signal: object? }");
    expect(rendered).toContain("{ encoding: null | undefined");
  });

  it("expands ambient global aliases referenced from imported module overloads", async () => {
    const globalDeclarations = parseSource(
      `type BufferEncoding = "utf8" | "utf-8"`,
      { language: "typescript" }
    ).ast!.body;
    const fsDecls = parseAmbientModule(
      `declare module "node:fs" {
        export type OpenMode = string;
        export type PathLike = string;
        export interface ObjectEncodingOptions {
          encoding?: BufferEncoding | null | undefined;
        }
      }`,
      "node:fs"
    );
    const eventsDecls = parseAmbientModule(
      `declare module "node:events" {
        export interface Abortable {
          signal?: AbortSignal;
        }
        export interface AbortSignal {}
      }`,
      "node:events"
    );
    const fsPromisesDecls = parseAmbientModule(
      `declare module "fs/promises" {
        import { Abortable } from "node:events";
        import { ObjectEncodingOptions, OpenMode, PathLike } from "node:fs";
        export interface FileHandle {}
        interface FlagAndOpenMode {
          flag?: OpenMode | undefined;
        }
        export function readFile(
          path: PathLike | FileHandle,
          options: (ObjectEncodingOptions & FlagAndOpenMode & Abortable) | null,
        ): Promise<string>;
        export function readFile(
          path: PathLike | FileHandle,
          options: ({ encoding: BufferEncoding, flag?: OpenMode | undefined } & Abortable) | BufferEncoding,
        ): Promise<string>;
      }`,
      "fs/promises"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:fs", fsDecls],
      ["node:events", eventsDecls],
      ["fs/promises", fsPromisesDecls]
    ]);

    const ast = parseSource(`import { readFile } from "fs/promises"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations,
      ambientGlobalDeclarations: globalDeclarations
    });

    const rendered = typeToString(importedSymbols.get("readFile")!.type!);
    expect(rendered).toContain('"utf8" | "utf-8"');
  });

  it("does not recurse forever on ambient interfaces that reference themselves indirectly", async () => {
    const eventsDecls = parseAmbientModule(
      `declare module "node:events" {
        export interface AbortSignal {
          parent?: AbortSignal;
        }
        export interface Abortable {
          signal?: AbortSignal;
        }
      }`,
      "node:events"
    );
    const fsDecls = parseAmbientModule(
      `declare module "node:fs" {
        export type OpenMode = string;
        export type PathLike = string;
      }`,
      "node:fs"
    );
    const fsPromisesDecls = parseAmbientModule(
      `declare module "fs/promises" {
        import { Abortable } from "node:events";
        import { OpenMode, PathLike } from "node:fs";
        export interface FileHandle {}
        export function readFile(
          path: PathLike | FileHandle,
          options: ({ encoding: string, flag?: OpenMode | undefined } & Abortable) | string,
        ): Promise<string>;
      }`,
      "fs/promises"
    );
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:events", eventsDecls],
      ["node:fs", fsDecls],
      ["fs/promises", fsPromisesDecls]
    ]);

    const ast = parseSource(`import { readFile } from "fs/promises"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });

    expect(importedSymbols.get("readFile")?.type?.kind).toBe(AnalysisTypeKind.Function);
    expect(typeToString(importedSymbols.get("readFile")!.type!)).toContain("Promise<string>");
  });

  it("resolves default import type from ambient module direct exports as a module-shaped object", async () => {
    const utilDecls = parseAmbientModule(
      `declare module "node:util" {
        export function format(value: string): string;
        export function inspect(value: unknown): string;
      }`,
      "node:util"
    );
    const ast = parseSource(`import util from "node:util"`, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations: new Map([["node:util", utilDecls]])
    });

    expect(typeToString(importedSymbols.get("util")!.type!)).toBe("{ format: (value: string) => string, inspect: (value: unknown) => string }");
    expect(importedSymbols.get("util")?.displayType).toBe('typeof import("node:util")');
  });

  it("resolves ambient import types and typeof import type queries", async () => {
    const utilDecls = parseAmbientModule(
      `declare module "node:util" {
        export interface FormatterOptions {
          trim?: boolean;
        }
        export function format(value: string, options?: FormatterOptions): string;
      }`,
      "node:util"
    );
    const loggerDecls = parseAmbientModule(
      `declare module "logger" {
        export interface LoggerShape {
          format: typeof import("node:util").format;
          options: import("node:util").FormatterOptions;
        }
        export const logger: LoggerShape;
      }`,
      "logger"
    );

    const ast = parseSource(`import { logger } from "logger"`, {}).ast!;
    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations: new Map([
        ["node:util", utilDecls],
        ["logger", loggerDecls]
      ])
    });

    expect(typeToString(importedSymbols.get("logger")!.type!)).toBe(
      "{ format: (value: string, options: { trim: boolean? }) => string, options: { trim: boolean? } }"
    );
  });

  it("reports unknown members on default imports from ambient modules", async () => {
    const utilDecls = parseAmbientModule(
      `declare module "node:util" {
        export function format(value: string): string;
      }`,
      "node:util"
    );
    const source = `import util from "node:util"\nutil.missing()\n`;
    const ast = parseSource(source, {}).ast!;

    const imported = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations: new Map([["node:util", utilDecls]])
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations: new Map([["node:util", utilDecls]]), importedSymbols: imported.importedSymbols });

    expect(session.semanticIssues.map((issue: { message: string }) => issue.message)).toContain(
      "Property 'missing' does not exist on type '{ format: (value: string) => string }'"
    );
  });

  it("resolves default import type from export= namespace ambient modules", async () => {
    const nodePathDecls = parseAmbientModule(
      `declare module "node:mypath" { export = mypath; }`,
      "node:mypath"
    );
    const mypathDecls = parseAmbientModule(
      `declare module "mypath" {
        namespace mypath {
          export function join(...paths: string[]): string;
          export function dirname(path: string): string;
        }
        export = mypath;
      }`,
      "mypath"
    );
    const ast = parseSource(`import path from "node:mypath"`, {}).ast!;

    const { importedSymbols } = await collectAllImportedDeclarations(ast, {
      uri: "file:///tmp/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations: new Map([
        ["node:mypath", nodePathDecls],
        ["mypath", mypathDecls]
      ])
    });

    expect(typeToString(importedSymbols.get("path")!.type!)).toBe("{ join: (...paths: string) => string, dirname: (path: string) => string }");
  });

  it("marks missing named imports from node_modules typings as invalid bindings", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-imported-decls-"));
    const packageDir = join(root, "node_modules", "preact");
    const consumerFile = join(root, "consumer.vx");

    await mkdir(packageDir, { recursive: true });
    await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "preact", types: "index.d.ts" }), "utf8");
    await writeFile(
      join(packageDir, "index.d.ts"),
      "export function h(): void;\nexport type ComponentChildren = string | number;\n",
      "utf8"
    );

    const source = 'import { h, UNEXISTANT_SYMBOL } from "preact"\n';
    const ast = parseSource(source, {}).ast!;
    const imported = await collectAllImportedDeclarations(ast, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root],
      getSessionForFilePath: async (filePath) => {
        const fileSource = await readFile(filePath, "utf8").catch(() => null);
        return fileSource === null ? null : createAnalysisSession(fileSource);
      }
    });

    expect(imported.importedSymbols.has("h")).toBe(true);
    expect(imported.invalidImportedBindings.has("UNEXISTANT_SYMBOL")).toBe(true);
  });

  it("tracks declaration origins for imported local-module declarations in the shared collection result", async () => {
    await import("../../cli/localVfs");
    const root = await mkdtemp(join(tmpdir(), "vexa-imported-decl-origins-"));
    const producerFile = join(root, "producer.vx");
    const consumerFile = join(root, "consumer.vx");

    await writeFile(
      producerFile,
      "export class Greeter { fun greet(): string => \"hi\" }\n",
      "utf8"
    );

    const source = 'import { Greeter } from "./producer"\n';
    const ast = parseSource(source, {}).ast!;
    const imported = await collectAllImportedDeclarations(ast, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root]
    });

    const origin = imported.importedSymbols.get("Greeter")?.declarationOrigin;
    expect(origin).not.toBeNull();
    expect(origin?.filePath).toBe(producerFile);
    expect(origin?.statement.kind).toBe(NodeKind.ClassStatement);
  });

  it("preserves inferred export types through transitive local imports", async () => {
    await import("../../cli/localVfs");
    const root = await mkdtemp(join(tmpdir(), "vexa-transitive-import-types-"));
    const factoryFile = join(root, "factory.vx");
    const stateFile = join(root, "state.vx");
    const consumerFile = join(root, "consumer.vx");

    await writeFile(
      factoryFile,
      "export interface Box<T> { value: T }\nexport func makeBox<T>(value: T): Box<T> => ({ value })\n",
      "utf8"
    );
    await writeFile(
      stateFile,
      'import { makeBox } from "./factory.vx"\nexport const names = makeBox<string[]>(["Ada"])\n',
      "utf8"
    );
    const source = 'import { names } from "./state.vx"\nconst count = names.value.length\n';
    await writeFile(consumerFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root],
      getSessionForFilePath: async (filePath) => {
        const fileSource = await readFile(filePath, "utf8").catch(() => null);
        return fileSource === null ? null : createAnalysisSession(fileSource);
      }
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: imported.externalDeclarations,
      importedSymbols: imported.importedSymbols,
      invalidImportedBindings: imported.invalidImportedBindings
    });

    expect(typeToString(imported.importedSymbols.get("names")!.type!)).toContain("Box<string[]>");
    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("tracks declaration origins for aliased node_modules exports in the shared collection result", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-imported-node-origin-"));
    const packageDir = join(root, "node_modules", "zod-like");
    const libDir = join(packageDir, "lib");
    const consumerFile = join(root, "consumer.vx");

    await mkdir(libDir, { recursive: true });
    await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "zod-like", types: "./index.d.ts" }), "utf8");
    await writeFile(join(packageDir, "index.d.ts"), 'export * from "./lib";\n', "utf8");
    await writeFile(join(libDir, "index.d.ts"), 'export * from "./types";\n', "utf8");
    await writeFile(
      join(libDir, "types.d.ts"),
      "declare function objectType(shape: unknown): unknown;\nexport { objectType as object };\n",
      "utf8"
    );

    const source = 'import { object } from "zod-like"\n';
    const ast = parseSource(source, {}).ast!;
    const imported = await collectAllImportedDeclarations(ast, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root]
    });

    const origin = imported.importedSymbols.get("object")?.declarationOrigin;
    expect(origin).not.toBeNull();
    expect(origin?.filePath).toBe(join(libDir, "types.d.ts"));
  });

  it("resolves a re-exported namespace binding with its generic schema hierarchy", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-zod4-namespace-"));
    const packageDir = join(root, "node_modules", "zod-like");
    const consumerFile = join(root, "consumer.vx");

    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "zod-like", types: "./index.d.ts" }),
      "utf8"
    );
    await writeFile(
      join(packageDir, "index.d.ts"),
      [
        'import * as z from "./external";',
        'export * from "./external";',
        'export { z };'
      ].join("\n"),
      "utf8"
    );
    await writeFile(
      join(packageDir, "external.d.ts"),
      [
        'export * as core from "./core";',
        'export * from "./schemas";',
        'export type { infer, input, output } from "./core";'
      ].join("\n"),
      "utf8"
    );
    await writeFile(
      join(packageDir, "core.d.ts"),
      [
        'export interface SomeType { _zod: { input: unknown; output: unknown } }',
        'export type input<T> = T extends { _zod: { input: any } } ? T["_zod"]["input"] : unknown;',
        'export type output<T> = T extends { _zod: { output: any } } ? T["_zod"]["output"] : unknown;',
        'export type { output as infer };'
      ].join("\n"),
      "utf8"
    );
    await writeFile(
      join(packageDir, "schemas.d.ts"),
      [
        'import * as core from "./core";',
        'export interface ZodType<Output = unknown, Input = Output> extends core.SomeType { _zod: { input: Input; output: Output }; parse(data: unknown): Output; }',
        'export interface ZodString extends ZodType<string, string> { min(length: number): this; }',
        'export interface ZodArray<T extends core.SomeType> extends ZodType<core.output<T>[], unknown[]> {}',
        'export interface ZodObject<T extends Record<string, core.SomeType>> extends ZodType<{ [K in keyof T]: core.output<T[K]> }, { [K in keyof T]: core.input<T[K]> }> { shape: T; }',
        'export interface ZodUnion<T extends readonly core.SomeType[]> extends ZodType<core.output<T[number]>> {}',
        'export interface ZodEnum<T extends readonly string[]> extends ZodType<T[number]> {}',
        'export interface ZodLiteral<T> extends ZodType<T> {}',
        'export declare function string(): ZodString;',
        'export declare function array<T extends core.SomeType>(element: T): ZodArray<T>;',
        'export declare function object<T extends Record<string, core.SomeType>>(shape: T): ZodObject<T>;',
        'export declare function union<T extends readonly core.SomeType[]>(options: T): ZodUnion<T>;',
        'export declare function enum<const T extends readonly string[]>(values: T): ZodEnum<T>;',
        'export declare function literal<const T extends readonly string[]>(value: T): ZodLiteral<T[number]>;',
        'export declare function literal<const T>(value: T): ZodLiteral<T>;'
      ].join("\n"),
      "utf8"
    );

    const source = [
      'import { z } from "zod-like"',
      'const StringSchema = z.string()',
      'type StringOutput = z.infer<typeof StringSchema>',
      'type StringInput = z.input<typeof StringSchema>',
      'const raw: StringInput = "Ada"',
      'const text: StringOutput = StringSchema.parse("Ada")',
      'const textUpper: string = text.toUpperCase()',
      'const UserSchema = z.object({ name: z.string().min(1) })',
      'const TagsSchema = z.array(z.string())',
      'const RoleSchema = z.enum(["admin", "user"])',
      'type Role = z.infer<typeof RoleSchema>',
      'const role: Role = "admin"',
      'const UnionSchema = z.union([z.literal("admin"), z.literal("user")])',
      'type User = z.infer<typeof UserSchema>',
      'const user: User = UserSchema.parse({ name: "Ada" })',
      'const upper: string = user.name.toUpperCase()'
    ].join("\n");
    await writeFile(consumerFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(consumerFile).toString(),
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: imported.externalDeclarations,
      importedSymbols: imported.importedSymbols,
      invalidImportedBindings: imported.invalidImportedBindings
    });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    const memberLineIndex = source.split("\n").findIndex((line) => line.includes("user.name"));
    const memberLine = source.split("\n")[memberLineIndex]!;
    expect(session.analysis?.getHoverAt(memberLineIndex, memberLine.indexOf("name") + 1)?.contents).toContain("string");
    const roleLineIndex = source.split("\n").findIndex((line) => line.includes("role: Role"));
    const roleLine = source.split("\n")[roleLineIndex]!;
    const roleHover = session.analysis?.getHoverAt(roleLineIndex, roleLine.indexOf("Role") + 1)?.contents ?? "";
    expect(roleHover).toContain('"admin"');
    expect(roleHover).toContain('"user"');
  });
});
