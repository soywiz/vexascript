import { readFile } from "node:fs/promises";
import { NodeKind } from "compiler/syntax/ast";
import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { createAnalysisSession } from "./analysisSession";
import { createSignatureHelp } from "./signatureHelp";
import { loadAmbientTypesForProject } from "compiler/modulegraph/ambientTypes";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { parseSource } from "compiler/parse";
import type { Statement } from "compiler/syntax/ast";

function readSignatureHelpFixture(path: string): Promise<string> {
  return readFile(new URL("../../../testFixtures/parity/signature-help/" + path, import.meta.url), "utf8");
}

function readSignatureHelpSource(name: string): Promise<string> {
  return readSignatureHelpFixture(name + ".input");
}

function parseAmbientModule(src: string, moduleName: string): Statement[] {
  const result = parseSource(src, { language: "typescript" });
  const ns = result.ast?.body?.find(
    (statement) => statement.kind === NodeKind.NamespaceStatement
      && (statement as { externalModuleName?: { value: string } }).externalModuleName?.value === moduleName
  ) as { body?: { body?: Statement[] } } | undefined;
  return ns?.body?.body ?? [];
}

describe("signature help", () => {
  it("provides function signature and active parameter index", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("function"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "sum(a: int, b: int): int",
          parameters: [{ label: "a: int" }, { label: "b: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 1
    });
  });

  it("provides signature help inside an empty call argument list", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("empty-arguments"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "greet(name: string): void",
          parameters: [{ label: "name: string" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("includes a receiver function's first argument in call signature help", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("receiver-function"));

    const session = createAnalysisSession(source);
    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);

    expect(help).toEqual({
      signatures: [
        {
          label: "block(this: T, a: int): void",
          parameters: [{ label: "this: T" }, { label: "a: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 1
    });
  });

  it("does not provide signature help before the opening parenthesis", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("before-parenthesis"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    expect(await createSignatureHelp(session.ast!, session.analysis!, line, character)).toBeNull();
  });

  it("does not provide signature help after the closing parenthesis", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("after-parenthesis"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    expect(await createSignatureHelp(session.ast!, session.analysis!, line, character)).toBeNull();
  });

  it("keeps signature help available for calls with a trailing comma while editing the next argument", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("trailing-comma"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "sum(a: int, b: int, c: int): int",
          parameters: [{ label: "a: int" }, { label: "b: int" }, { label: "c: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 2
    });
  });

  it("provides constructor signature for new expressions", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("new-primary-constructor"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "new Point(x: int, y: int)",
          parameters: [{ label: "x: int" }, { label: "y: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 1
    });
  });

  it("provides constructor signature help for class calls without new", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("implicit-constructor"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "Demo2(x: number, y: number): Demo2",
          parameters: [{ label: "x: number" }, { label: "y: number" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides base-constructor signature help in an extends clause", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("base-constructor"));
    const session = createAnalysisSession(source);

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);

    expect(help).toEqual({
      signatures: [
        {
          label: "GameObject(scene: string, name: string, visible?: boolean): GameObject",
          parameters: [
            { label: "scene: string" },
            { label: "name: string" },
            { label: "visible?: boolean" }
          ]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides constructor signature help for ambient global class calls without new", async () => {
    const runtime = parseSource(await readSignatureHelpFixture("ambient-global-constructor/globals.d.ts"), { language: "typescript" });
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-global-constructor"));

    const session = createAnalysisSession(source, {
      ambientDeclarations: runtime.ast?.body ?? []
    });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientDeclarations: session.ambientDeclarations
    });
    expect(help).toEqual({
      signatures: [
        {
          label: "Vector3(x: number, y: number, z: number): Vector3",
          parameters: [{ label: "x: number" }, { label: "y: number" }, { label: "z: number" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides signature help for static members on ambient runtime constructors", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("static-ambient-constructor"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help?.signatures[0]?.label).toEqual("parse(s: string): number");
    expect(help?.signatures[0]?.parameters).toEqual([{ label: "s: string" }]);
    expect(help?.activeParameter).toEqual(0);
  });

  it("provides signature help for members on ambient runtime interface globals", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-interface-global"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help?.signatures[0]?.label).toEqual("max(...values: number[]): number");
  });

  it("provides boxed builtin member signature help with optional params and return type", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("boxed-member"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "toFixed(fractionDigits?: number): string",
          parameters: [{ label: "fractionDigits?: number" }],
          documentation: "Returns a string representing a number in fixed-point notation.\n@param fractionDigits Number of digits after the decimal point. Must be in the range 0 - 100, inclusive."
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("keeps the variadic parameter highlighted for extra arguments", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("rest-parameters"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "format(first: string, ...rest: string[]): string",
          parameters: [{ label: "first: string" }, { label: "...rest: string[]" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 1
    });
  });

  it("resolves the innermost call inside a tail/brace lambda argument", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("nested-brace-call"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "inner(a: int, b: int): int",
          parameters: [{ label: "a: int" }, { label: "b: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 1
    });
  });

  it("returns null when cursor is outside invocation", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("outside-call"));
    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    expect(await createSignatureHelp(session.ast!, session.analysis!, line, character)).toBeNull();
  });

  it("provides signature help for annotations", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("annotation"));
    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "JsName(const name: string)",
          parameters: [{ label: "const name: string" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides signature help for annotations applied to class members", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("class-annotation"));
    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "Range(const min: number, const max: number)",
          parameters: [{ label: "const min: number" }, { label: "const max: number" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides signature help and docs for imported class methods", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-signature-help-"));
    const worldFile = join(root, "world.vx");
    const helloFile = join(root, "hello.vx");

    const worldSource = await readSignatureHelpFixture("imported-method/world.vx");
    const { source: helloSource, line, character } = sourceWithCursor(await readSignatureHelpSource("imported-method"));

    await writeFile(worldFile, worldSource, "utf8");
    await writeFile(helloFile, helloSource, "utf8");

    const session = createAnalysisSession(helloSource);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(
      session.ast!,
      session.analysis!,
      line,
      character,
      {
        uri: pathToFileURL(helloFile).toString(),
        sourceRoots: [root]
      }
    );

    expect(help).toEqual({
      signatures: [
        {
          label: "log(value: number): int",
          parameters: [{ label: "value: number" }],
          documentation: "Writes a number in the output stream."
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("specializes generic method signature help from instantiated type", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("generic-method"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "get(key: string): int",
          parameters: [{ label: "key: string" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("reads triple-slash documentation comments from the next declaration", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("method-documentation"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "find(str: string, sub: string): int",
          parameters: [{ label: "str: string" }, { label: "sub: string" }],
          documentation: "searches [sub] in [str]\nand returns its index or -1"
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("reads triple-slash documentation comments for local function calls", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("function-documentation"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "demo(str: string, sub: string): int",
          parameters: [{ label: "str: string" }, { label: "sub: string" }],
          documentation: "searches [sub] in [str]\nand returns its index or -1"
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("specializes signature help for inherited generic methods", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("inherited-generic-method"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "get(key: string): string",
          parameters: [{ label: "key: string" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides signature help for members of a node_modules namespace", async () => {
    const packageDeclarations = await readSignatureHelpFixture("package-namespace/index.d.ts");
    const root = await mkdtemp(join(tmpdir(), "vexa-sig-nm-"));
    const pkgDir = join(root, "node_modules", "pkg");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "index.d.ts"), packageDeclarations, "utf8");
    await writeFile(
      join(pkgDir, "package.json"),
      await readSignatureHelpFixture("package-namespace/package.json"),
      "utf8"
    );

    const mainPath = join(root, "main.vx");
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("package-namespace"));
    await writeFile(mainPath, source, "utf8");

    const ctx = { uri: pathToFileURL(mainPath).href, sourceRoots: [root], getSessionForFilePath: () => null };
    const baseSession = createAnalysisSession(source);
    const collected = await collectAllImportedDeclarations(baseSession.ast!, ctx);
    const session = createAnalysisSession(source, { externalDeclarations: collected.externalDeclarations, importedSymbols: collected.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, ctx);
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.label).toBe("helper(input: string, count: number): Result");
    expect(help!.signatures[0]!.parameters).toEqual([
      { label: "input: string" },
      { label: "count: number" }
    ]);
    expect(help!.activeSignature).toBe(0);
    expect(help!.activeParameter).toBe(1);
  });

  it("shows all overloads for overloaded interface methods and selects the best matching signature", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("overload-no-arguments"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).not.toBeNull();
    expect(help!.signatures.length).toBeGreaterThan(1);

    const noArgSig = help!.signatures.find((s) => s.parameters?.length === 0);
    const valueSig = help!.signatures.find((s) => s.parameters && s.parameters.length > 0);
    expect(noArgSig).toBeTruthy();
    expect(valueSig).toBeTruthy();

    // With 0 active params, the first 0-parameter overload should be active
    expect(help!.signatures[help!.activeSignature!]?.parameters?.length ?? 0).toBe(0);
  });

  it("selects the overload whose parameter count covers the active argument position", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("overload-with-argument"));

    const session = createAnalysisSession(source);
    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).not.toBeNull();
    expect(help!.signatures.length).toBeGreaterThan(1);
    // With 1 active param, an overload that accepts a value should be selected
    const activeSig = help!.signatures[help!.activeSignature!];
    expect(activeSig?.parameters?.length ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("uses the concise ambient imported signature text for node typings", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-sig-ambient-"));
    const nodeTypesDir = join(root, "node_modules", "@types", "node");
    const mainPath = join(root, "main.vx");
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("node-read-file"));

    await mkdir(nodeTypesDir, { recursive: true });
    await writeFile(
      join(nodeTypesDir, "package.json"),
      await readSignatureHelpFixture("node-types.package.json"),
      "utf8"
    );
    await writeFile(
      join(nodeTypesDir, "index.d.ts"),
      await readSignatureHelpFixture("node-read-file/index.d.ts"),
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

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.label).toContain("PathLike | FileHandle");
    expect(help!.signatures[0]!.label).not.toContain("string | Buffer | URL | object");
  });

  it("provides signature help for default-imported ambient module members", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-default-import"));
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:util", parseAmbientModule(
        await readSignatureHelpFixture("ambient-default-import/index.d.ts"),
        "node:util"
      )]
    ]);

    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).toEqual({
      signatures: [
        {
          label: "format(value: string, inspectOptions?: { colors?: boolean }): string",
          parameters: [
            { label: "value: string" },
            { label: "inspectOptions?: { colors?: boolean }" }
          ]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("does not expand ambient named types in default-import member signatures", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-named-types"));
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:util", parseAmbientModule(
        await readSignatureHelpFixture("ambient-named-types/index.d.ts"),
        "node:util"
      )]
    ]);

    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.label).toBe("formatWithOptions(inspectOptions: InspectOptions, format?: any, ...param: any[]): string");
    expect(help!.signatures[0]!.label).not.toContain("{ colors");
  });

  it("provides signature help for namespace-imported ambient module members", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-namespace-import"));
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:util", parseAmbientModule(
        await readSignatureHelpFixture("ambient-namespace-import/index.d.ts"),
        "node:util"
      )]
    ]);

    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).toEqual({
      signatures: [
        {
          label: "format(value: string, inspectOptions?: { colors?: boolean }): string",
          parameters: [
            { label: "value: string" },
            { label: "inspectOptions?: { colors?: boolean }" }
          ]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("includes block documentation for default-imported ambient module members", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-default-docs"));
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:util", parseAmbientModule(
        await readSignatureHelpFixture("ambient-default-docs/index.d.ts"),
        "node:util"
      )]
    ]);

    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.documentation).toBe("Formats a string using util-style placeholders.");
  });

  it("includes block documentation for directly imported ambient module functions", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-named-docs"));
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["node:fs/promises", parseAmbientModule(
        await readSignatureHelpFixture("ambient-named-docs/index.d.ts"),
        "node:fs/promises"
      )]
    ]);

    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.documentation).toBe("Reads the entire contents of a file.");
  });

  it("falls back to display-string parsing when only a display type is available for the callee", async () => {
    // When an imported function variable only has a display type string (no
    // structured AnalysisType), signatureInfosFromDisplayFunctionType should
    // parse the display string and produce the correct signature.
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("callable-type"));

    // Provide a display type string but no structured type — this forces the
    // display-string fallback path in buildSignaturesFromSymbol.
    const importedSymbols = new Map([
      ["transform", { displayType: "(a: number, b: number) => number" }]
    ]);
    const session = createAnalysisSession(source, { importedSymbols: importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).not.toBeNull();
    expect(help!.signatures[0]!.label).toBe("transform(a: number, b: number): number");
    expect(help!.signatures[0]!.parameters).toEqual([
      { label: "a: number" },
      { label: "b: number" }
    ]);
    expect(help!.activeSignature).toBe(0);
    expect(help!.activeParameter).toBe(0);
  });

  it("selects the overload with enough parameters for the active argument position", async () => {
    // Two overloads: one with 1 parameter, one with 2. When the cursor is on
    // the second argument, bestActiveSignature should pick the 2-parameter overload.
    const ambientModuleDeclarations = new Map<string, Statement[]>([
      ["helpers", parseAmbientModule(
        await readSignatureHelpFixture("ambient-overloads/index.d.ts"),
        "helpers"
      )]
    ]);

    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("ambient-overloads"));
    const baseSession = createAnalysisSession(source, { ambientModuleDeclarations: ambientModuleDeclarations });
    const imported = await collectAllImportedDeclarations(baseSession.ast!, {
      uri: "file:///virtual/main.vx",
      sourceRoots: [],
      ambientModuleDeclarations
    });
    const session = createAnalysisSession(source, { externalDeclarations: imported.externalDeclarations, ambientModuleDeclarations, importedSymbols: imported.importedSymbols });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      ambientModuleDeclarations
    });
    expect(help).not.toBeNull();
    expect(help!.signatures.length).toBe(2);
    // The 2-parameter overload should be the active signature
    const activeSig = help!.signatures[help!.activeSignature!];
    expect(activeSig?.parameters?.length).toBe(2);
    expect(help!.activeParameter).toBe(1);
  });

  it("provides constructor signature help with cursor markers", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("constructor-cursor"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "new Rectangle(width: int, height: int)",
          parameters: [{ label: "width: int" }, { label: "height: int" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });

  it("provides explicit constructor signature help with new", async () => {
    const { source, line, character } = sourceWithCursor(await readSignatureHelpSource("new-constructor"));

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character);
    expect(help).toEqual({
      signatures: [
        {
          label: "new Demo2(x: number, y: number)",
          parameters: [{ label: "x: number" }, { label: "y: number" }]
        }
      ],
      activeSignature: 0,
      activeParameter: 0
    });
  });
});
