import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { createAnalysisSession } from "./analysisSession";
import { collectCrossFileTypeDiagnostics, collectModuleNotFoundDiagnostics } from "./crossFileTypeDiagnostics";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { loadAmbientTypesForProject } from "compiler/modulegraph/ambientTypes";
import { getEcmaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";

describe("cross-file type diagnostics", () => {
  it("uses the inherited constructor when a base factory returns a class", async () => {
    const session = createAnalysisSession(dedent`
      class Parent { constructor(public name: string) {} }
      function base() { return Parent }
      class Child extends base() {}
      new Child("Ada")
    `);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: "file:///base-factory.vx",
      session,
      sourceRoots: [],
      getSessionForFilePath: async () => null
    });
    expect(diagnostics).toEqual([]);
  });

  it("does not search the workspace for ambient member calls already resolved by analysis", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-resolved-ambient-"));
    await writeFile(join(root, "unrelated.vx"), "class Unrelated {}\n", "utf8");
    const ambientSource = dedent`
      interface Element {}
      interface Document {
        getElementById(id: string): Element | null
      }
      declare const document: Document
    `;
    const source = `document.getElementById("app")`;
    const ambientProgram = createAnalysisSession(ambientSource).ast!;
    const session = createAnalysisSession(source, {
      ambientDeclarations: ambientProgram.body
    });
    let sessionRequests = 0;

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(join(root, "main.vx")).toString(),
      session,
      sourceRoots: [root],
      getSessionForFilePath: async () => {
        sessionRequests += 1;
        return null;
      }
    });

    expect(diagnostics).toEqual([]);
    expect(sessionRequests).toBe(0);
  });

  it("accepts implicit VexaScript exports for imported extension properties", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const utilsFile = join(root, "utils.vx");
    const htmlFile = join(root, "html.vx");

    await writeFile(utilsFile, await readParitySource("diagnostic-projects/extension-property/utils.vx"), "utf8");
    const source = await readParitySource("diagnostic-projects/extension-property/html.vx");
    await writeFile(htmlFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const collected = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(htmlFile).toString(),
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, { externalDeclarations: collected.externalDeclarations, importedSymbols: collected.importedSymbols });
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(htmlFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(collected.invalidImportedBindings.has("point")).toBe(false);
    expect(session.analysis?.getUnusedImportIdentifiers().map((identifier) => identifier.name)).toEqual([]);
    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("accepts implicit VexaScript exports for imported extension methods", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const utilsFile = join(root, "utils.vx");
    const htmlFile = join(root, "html.vx");

    await writeFile(utilsFile, await readParitySource("diagnostic-projects/extension-method/utils.vx"), "utf8");
    const source = await readParitySource("diagnostic-projects/extension-method/html.vx");
    await writeFile(htmlFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const collected = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(htmlFile).toString(),
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, { externalDeclarations: collected.externalDeclarations, importedSymbols: collected.importedSymbols });
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(htmlFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(collected.invalidImportedBindings.has("addTo")).toBe(false);
    expect(session.analysis?.getUnusedImportIdentifiers().map((identifier) => identifier.name)).toEqual([]);
    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("infers imported class instances through generic constructor parameters", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-constructor-inference-"));
    const coreFile = join(root, "core.vx");
    const rigidbodyFile = join(root, "rigidbody.vx");
    const mainFile = join(root, "main.vx");

    await writeFile(coreFile, await readParitySource("diagnostic-projects/generic-constructor/core.vx"), "utf8");
    await writeFile(rigidbodyFile, await readParitySource("diagnostic-projects/generic-constructor/rigidbody.vx"), "utf8");
    const source = await readParitySource("diagnostic-projects/generic-constructor/main.vx");
    await writeFile(mainFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainFile).toString(),
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: imported.externalDeclarations,
      importedSymbols: imported.importedSymbols
    });
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("uses the imported package class without probing unrelated files for a matching interface", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-package-receiver-"));
    const pkg = join(root, "node_modules", "test-router");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), '{"name":"test-router","types":"index.d.ts"}');
    await writeFile(join(pkg, "index.d.ts"), 'export { RouterRequest } from "./request"');
    await writeFile(join(pkg, "request.d.ts"), "export declare class RouterRequest<T> { path: T }");
    const unrelated = join(root, "other.vx");
    await writeFile(unrelated, "interface RouterRequest { unrelated: string }");
    const uri = pathToFileURL(join(root, "main.vx")).href;
    const source = 'import { RouterRequest } from "test-router"\nconst req = new RouterRequest<string>()';
    const imported = await collectAllImportedDeclarations(createAnalysisSession(source).ast!, { uri, sourceRoots: [root] });
    const session = createAnalysisSession(source, imported);
    let probes = 0;
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri, session, sourceRoots: [root],
      getSessionForFilePath(file) {
        if (file === unrelated) probes++;
        return null;
      }
    });
    expect(session.semanticIssues).toEqual([]);
    expect(diagnostics).toEqual([]);
    expect(probes).toBe(0);
  });

  it("does not let a transitive dependency alias shadow a project class", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-type-collision-"));
    const packageDir = join(root, "node_modules", "color-like");
    const inputFile = join(root, "Input.vx");
    const sceneFile = join(root, "GameScene.vx");
    const mainFile = join(root, "main.vx");

    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/type-collision/packages/color-like/package.json"),
      "utf8"
    );
    await writeFile(join(packageDir, "index.d.ts"), await readParitySource("diagnostic-projects/dependencies/type-collision/packages/color-like/index.d.ts"), "utf8");
    await writeFile(inputFile, await readParitySource("diagnostic-projects/dependencies/type-collision/Input.vx"), "utf8");
    await writeFile(sceneFile, await readParitySource("diagnostic-projects/dependencies/type-collision/GameScene.vx"), "utf8");
    const source = await readParitySource("diagnostic-projects/dependencies/type-collision/main.vx");
    await writeFile(mainFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainFile).toString(),
      sourceRoots: [root]
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: imported.externalDeclarations,
      externalDeclarationLocations: imported.externalDeclarationLocations,
      importedSymbols: imported.importedSymbols
    });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
  });

  it("memoizes local import graphs with shared and cyclic dependencies", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-import-cache-"));
    const mainFile = join(root, "main.vx");
    await writeFile(join(root, "shared.vx"), dedent`
      import { A } from "./a.vx"
      export class Shared {}
    `, "utf8");
    await writeFile(join(root, "a.vx"), dedent`
      import { Shared } from "./shared.vx"
      export class A(val shared: Shared)
    `, "utf8");
    await writeFile(join(root, "b.vx"), dedent`
      import { Shared } from "./shared.vx"
      export class B(val shared: Shared)
    `, "utf8");
    const source = dedent`
      import { A } from "./a.vx"
      import { B } from "./b.vx"
      fun use(a: A, b: B): void {}
    `;
    await writeFile(mainFile, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const cache = new Map();
    await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainFile).toString(),
      sourceRoots: [root],
      importedDeclarationsCache: cache
    });

    expect([...cache.keys()].sort()).toEqual([
      join(root, "a.vx"),
      join(root, "b.vx"),
      mainFile,
      join(root, "shared.vx")
    ].sort());
  });

  it("reports argument count and type errors for imported class methods", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/imported-arguments/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/imported-arguments/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).toContain(
      "Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number'"
    );
    expect(messages).toContain(
      "Argument 2 of type 'number' is not assignable to parameter 'text' of type 'string'"
    );
    expect(messages).toContain("Expected at least 2 argument(s), but got 1");
    expect(messages).toContain("Expected at most 2 argument(s), but got 3");
    expect(messages).toContain(
      "Unexpected argument 3; function expects at most 2 argument(s)"
    );
  });

  it("reports missing constructor arguments for imported classes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    await writeFile(worldFile, await readParitySource("diagnostic-projects/missing-constructor/world.vx"), "utf8");
    await writeFile(helloFile, await readParitySource("diagnostic-projects/missing-constructor/hello.vx"), "utf8");

    const session = createAnalysisSession(await readParitySource("diagnostic-projects/missing-constructor/hello.vx"));
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(
      diagnostics.filter((diagnostic) => diagnostic.message === "Expected at least 2 argument(s), but got 0")
    ).toHaveLength(2);
  });

  it("accepts ambient constructor-interface globals when class-call syntax passes arguments", async () => {
    const source = await readParitySource("diagnostic-projects/ambient-constructor/main.vx");

    const session = createAnalysisSession(source, { ambientDeclarations: getEcmaScriptRuntimeProgram().body });
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: "file:///map-constructor-call.vx",
      session,
      sourceRoots: []
    });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("reports importing a symbol that the target module does not export", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    await writeFile(worldFile, await readParitySource("diagnostic-projects/dependencies/missing-local-export/world.vx"), "utf8");
    await writeFile(
      helloFile,
      await readParitySource("diagnostic-projects/dependencies/missing-local-export/hello.vx"),
      "utf8"
    );

    const session = createAnalysisSession(dedent`
      import { Point, MissingPoint } from "./world"
      fun demo() {
        Point(1)
      }
      `);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      "Module './world' has no exported symbol 'MissingPoint'"
    );
    expect(
      diagnostics.find((diagnostic) => diagnostic.message === "Module './world' has no exported symbol 'MissingPoint'")
        ?.range.start
    ).toEqual({ line: 0, character: 16 });
  });

  it("reports importing a missing symbol from an ambient module", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const nodeTypesDir = join(root, "node_modules", "@types", "node");
    const mainPath = join(root, "main.vx");
    const source =
      await readParitySource("diagnostic-projects/dependencies/missing-ambient-export/main.vx");

    await mkdir(nodeTypesDir, { recursive: true });
    await writeFile(
      join(nodeTypesDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/missing-ambient-export/packages/@types/node/package.json"),
      "utf8"
    );
    await writeFile(
      join(nodeTypesDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/missing-ambient-export/packages/@types/node/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const ambient = await loadAmbientTypesForProject(mainPath, ["node"]);
    const session = createAnalysisSession(source, { ambientDeclarations: ambient.globalDeclarations, ambientModuleDeclarations: ambient.moduleDeclarations, ambientModuleLocations: ambient.moduleDeclarationLocations });

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });
    const baseSession = createAnalysisSession(source);
    const collected = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      ambientGlobalDeclarations: ambient.globalDeclarations,
      ambientModuleDeclarations: ambient.moduleDeclarations
    });
    const resolvedSession = createAnalysisSession(source, { externalDeclarations: collected.externalDeclarations, ambientDeclarations: ambient.globalDeclarations, ambientModuleDeclarations: ambient.moduleDeclarations, ambientModuleLocations: ambient.moduleDeclarationLocations, importedSymbols: collected.importedSymbols });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      "Module 'fs/promises' has no exported symbol 'UNEXISTANT_UNEXISTANT_UNEXISTANT'"
    );
    expect(resolvedSession.semanticIssues.map((issue) => issue.message)).toContain(
      "Type 'unknown' is not callable"
    );
    expect(
      diagnostics.find((diagnostic) => diagnostic.message === "Module 'fs/promises' has no exported symbol 'UNEXISTANT_UNEXISTANT_UNEXISTANT'")
        ?.range.start
    ).toEqual({ line: 0, character: 19 });
  });

  it("reports importing a missing symbol from node_modules typings", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const packageDir = join(root, "node_modules", "preact");
    const helloFile = join(root, "hello.vx");

    await mkdir(packageDir, { recursive: true });
    await writeFile(join(packageDir, "package.json"), await readParitySource("diagnostic-projects/dependencies/missing-package-export/packages/preact/package.json"), "utf8");
    await writeFile(
      join(packageDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/missing-package-export/packages/preact/index.d.ts"),
      "utf8"
    );
    await writeFile(
      helloFile,
      await readParitySource("diagnostic-projects/dependencies/missing-package-export/hello.vx"),
      "utf8"
    );

    const session = createAnalysisSession(dedent`
      import { h, UNEXISTANT_SYMBOL } from "preact"
      fun demo() {
        h()
      }
    `);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      "Module 'preact' has no exported symbol 'UNEXISTANT_SYMBOL'"
    );
  });

  it("anchors member-call arity diagnostics on the member name", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/member-arity/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/member-arity/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(
      diagnostics.find((diagnostic) => diagnostic.message === "Expected at least 1 argument(s), but got 0")
        ?.range.start
    ).toEqual({ line: 3, character: 9 });
  });

  it("does not duplicate same-file member-call arity diagnostics already reported by analysis", async () => {
    const source = await readParitySource("diagnostic-projects/local-arity/main.vx");

    const session = createAnalysisSession(source);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: "file:///demo.vx",
      session,
      sourceRoots: []
    });

    expect(
      diagnostics.some((diagnostic) => diagnostic.message === "Expected at least 1 argument(s), but got 0")
    ).toBe(false);
  });

  it("reports non-callable member usage", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/non-callable/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/non-callable/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).toContain("Property 'level' of type 'Logger' is not callable");
  });

  it("accepts string arguments for ambient aliased union parameter types from imported node-style modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const nodeTypesDir = join(root, "node_modules", "@types", "node");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/ambient-union/main.vx");

    await mkdir(nodeTypesDir, { recursive: true });
    await writeFile(
      join(nodeTypesDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/ambient-union/packages/@types/node/package.json"),
      "utf8"
    );
    await writeFile(
      join(nodeTypesDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/ambient-union/packages/@types/node/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const ambient = await loadAmbientTypesForProject(mainPath, ["node"]);
    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      ambientModuleDeclarations: ambient.moduleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientDeclarations: ambient.globalDeclarations, ambientModuleDeclarations: ambient.moduleDeclarations, ambientModuleLocations: ambient.moduleDeclarationLocations, importedSymbols: imported.importedSymbols });

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).not.toContain(
      "Argument 1 of type 'string' is not assignable to parameter 'path' of type 'PathLike | FileHandle'"
    );
  });

  it("does not report missing exports for node_modules imports that already resolved symbol types", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const pkgDir = join(root, "node_modules", "preact");
    const hooksDir = join(pkgDir, "hooks");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/subpath-exports/main.vx");

    await mkdir(join(pkgDir, "src"), { recursive: true });
    await mkdir(join(hooksDir, "src"), { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/subpath-exports/packages/preact/package.json"),
      "utf8"
    );
    await writeFile(join(pkgDir, "src", "index.d.ts"), await readParitySource("diagnostic-projects/dependencies/subpath-exports/packages/preact/src/index.d.ts"), "utf8");
    await writeFile(
      join(hooksDir, "src", "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/subpath-exports/packages/preact/hooks/src/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      getSessionForFilePath: () => null
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, importedSymbols: imported.importedSymbols });

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).not.toContain(
      "Module 'preact/hooks' has no exported symbol 'useState'"
    );
  });

  it("does not type-check member calls resolved from node_modules declaration files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const pkgDir = join(root, "node_modules", "pixi.js");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/declaration-member-calls/main.vx");

    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/declaration-member-calls/packages/pixi.js/package.json"),
      "utf8"
    );
    await writeFile(
      join(pkgDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/declaration-member-calls/packages/pixi.js/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      getSessionForFilePath: () => null
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, importedSymbols: imported.importedSymbols });

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("resolves indexed getter types through imported generic defaults", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-indexed-getter-"));
    const pkgDir = join(root, "node_modules", "pixi-like");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/generic-indexed-getter/main.vx");

    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/generic-indexed-getter/packages/pixi-like/package.json"),
      "utf8"
    );
    await writeFile(join(pkgDir, "index.d.ts"), await readParitySource("diagnostic-projects/dependencies/generic-indexed-getter/packages/pixi-like/index.d.ts"), "utf8");
    await writeFile(mainPath, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      getSessionForFilePath: () => null
    });
    const session = createAnalysisSession(source, {
      externalDeclarations: imported.externalDeclarations,
      importedSymbols: imported.importedSymbols
    });
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("specializes inherited node_modules class state from subclass field initializers", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const packageDir = join(root, "node_modules", "preact-like");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/specialized-component-state/main.vx");

    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/specialized-component-state/packages/preact-like/package.json"),
      "utf8"
    );
    await writeFile(
      join(packageDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/specialized-component-state/packages/preact-like/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      getSessionForFilePath: () => null
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, importedSymbols: imported.importedSymbols });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it("accepts ambient imported overloads selected by an options object argument", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const nodeTypesDir = join(root, "node_modules", "@types", "node");
    const mainPath = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/ambient-options-overloads/main.vx");

    await mkdir(nodeTypesDir, { recursive: true });
    await writeFile(
      join(nodeTypesDir, "package.json"),
      await readParitySource("diagnostic-projects/dependencies/ambient-options-overloads/packages/@types/node/package.json"),
      "utf8"
    );
    await writeFile(
      join(nodeTypesDir, "index.d.ts"),
      await readParitySource("diagnostic-projects/dependencies/ambient-options-overloads/packages/@types/node/index.d.ts"),
      "utf8"
    );
    await writeFile(mainPath, source, "utf8");

    const ambient = await loadAmbientTypesForProject(mainPath, ["node"]);
    const baseSession = createAnalysisSession(source);
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: pathToFileURL(mainPath).toString(),
      sourceRoots: [root],
      ambientModuleDeclarations: ambient.moduleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientDeclarations: ambient.globalDeclarations, ambientModuleDeclarations: ambient.moduleDeclarations, ambientModuleLocations: ambient.moduleDeclarationLocations, importedSymbols: imported.importedSymbols });

    expect(session.semanticIssues.map((issue) => issue.message)).toEqual([]);

    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(mainPath).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics).toEqual([]);
  });

  it("supports variadic imported class methods", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/variadic/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/variadic/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).not.toContain("Expected at most 1 argument(s), but got 3");
    expect(messages).toContain(
      "Argument 2 of type 'string' is not assignable to parameter 'values' of type 'number[]'"
    );
  });

  it("reports cross-file incompatible assignment to class member", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/incompatible/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/incompatible/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("specializes generic method arguments and return diagnostics across files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/generic-method/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/generic-method/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).toContain(
      "Argument 1 of type 'number' is not assignable to parameter 'key' of type 'string'"
    );
  });

  it("specializes inherited generic method arguments across files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/inherited-generics/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/inherited-generics/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });
    const messages = diagnostics.map((diagnostic) => diagnostic.message);

    expect(messages).toContain(
      "Argument 1 of type 'number' is not assignable to parameter 'key' of type 'string'"
    );
  });

  it("reports an error when the imported module file does not exist", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const helloFile = join(root, "hello.vx");

    const helloSource = dedent`
      import { milliseconds, delay } from "../testFixtures/unexistant_file.vx"
      class Demo {
        var x = 0.0
      }
    `;

    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectModuleNotFoundDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session
    });

    expect(diagnostics.map((d) => d.message)).toContain(
      "Cannot find module '../testFixtures/unexistant_file.vx'"
    );
    const diag = diagnostics.find((d) => d.message === "Cannot find module '../testFixtures/unexistant_file.vx'");
    expect(diag?.range.start.line).toEqual(0);
  });

  it("does not report module-not-found for a bare specifier resolved via node_modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const pkgDir = join(root, "node_modules", "mylib");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "index.d.ts"), await readParitySource("diagnostic-projects/dependencies/available-bare-package/packages/mylib/index.d.ts"), "utf8");
    await writeFile(join(pkgDir, "package.json"), await readParitySource("diagnostic-projects/dependencies/available-bare-package/packages/mylib/package.json"), "utf8");
    const mainFile = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/available-bare-package/main.vx");
    await writeFile(mainFile, source, "utf8");

    const session = createAnalysisSession(source);
    const diagnostics = await collectModuleNotFoundDiagnostics({
      uri: pathToFileURL(mainFile).toString(),
      session
    });

    expect(diagnostics.map((d) => d.message)).not.toContain("Cannot find module 'mylib'");
  });

  it("reports module-not-found for a bare specifier not in node_modules", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const mainFile = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/missing-bare-package/main.vx");
    await writeFile(mainFile, source, "utf8");

    const session = createAnalysisSession(source);
    const diagnostics = await collectModuleNotFoundDiagnostics({
      uri: pathToFileURL(mainFile).toString(),
      session
    });

    expect(diagnostics.map((d) => d.message)).toContain("Cannot find module 'nonexistent-package'");
  });

  it("does not report module-not-found when a node: builtin is available via the base ambient module name", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const mainFile = join(root, "main.vx");
    const source = await readParitySource("diagnostic-projects/dependencies/ambient-builtin/main.vx");
    await writeFile(mainFile, source, "utf8");

    const session = createAnalysisSession(source, { ambientModuleDeclarations: new Map([["os", []]]) });
    const diagnostics = await collectModuleNotFoundDiagnostics({
      uri: pathToFileURL(mainFile).toString(),
      session
    });

    expect(diagnostics.map((d) => d.message)).not.toContain("Cannot find module 'node:os'");
  });

  it("reports cross-file call errors nested in arrow-function expressions", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-types-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readParitySource("diagnostic-projects/nested-call/world.vx");
    const helloSource = await readParitySource("diagnostic-projects/nested-call/hello.vx");

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    const diagnostics = await collectCrossFileTypeDiagnostics({
      uri: pathToFileURL(helloFile).toString(),
      session,
      sourceRoots: [root]
    });

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toContain(
      "Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number'"
    );
  });
});
