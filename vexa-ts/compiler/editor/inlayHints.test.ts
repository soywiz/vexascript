import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, readFile, tmpdir, writeFile } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { createAnalysisSession } from "./analysisSession";
import { createInlayHints } from "./inlayHints";
import { builtinType, functionType, namedType } from "compiler/analysis/types";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { loadAmbientTypesForProject } from "compiler/modulegraph/ambientTypes";
import { ensureDomProgram } from "compiler/runtime/domDeclarations";

function inlayFixture(path: string): Promise<string> {
  return readFile(new URL("../../../testFixtures/parity/inlay-hints/" + path, import.meta.url), "utf8");
}

describe("inlay hints", () => {
  it("provides inferred type hints and parameter name hints", async () => {
    const source = await inlayFixture("inferred-functions.input");

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      {
        start: { line: 0, character: 0 },
        end: { line: 20, character: 0 }
      }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));
    const returnHints = hints.filter((hint) => hint.label === ": int");
    const lines = source.split("\n");

    expect(labels).toContain(": int");
    expect(returnHints).toContainEqual(
      expect.objectContaining({
        position: {
          line: 5,
          character: lines[5]!.indexOf(")") + 1
        }
      })
    );
  });

  it("uses the checked member signature without scanning unrelated files for parameter hints", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-hints-member-"));
    await writeFile(join(root, "unrelated.vx"), "class Unrelated {}");
    const session = createAnalysisSession(await inlayFixture("checked-members.input"));
    let reads = 0;
    const hints = await createInlayHints(session.ast!, session.analysis!, {
      start: { line: 0, character: 0 }, end: { line: 5, character: 0 }
    }, {
      uri: pathToFileURL(join(root, "consumer.vx")).toString(),
      sourceRoots: [root],
      getSessionForFilePath() { reads++; return null; }
    }, { parameters: true, types: false });
    expect(hints.map(hint => hint.label)).toEqual(["payload: ", "value: ", "separator: "]);
    expect(reads).toBe(0);
  });

  it("uses unions for inferred function return hints", async () => {
    const source = await inlayFixture("return-union.input");
    const session = createAnalysisSession(source);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": int | string");
  });

  it("provides constructor parameter name hints for new expressions", async () => {
    const source = await inlayFixture("new-parameters.input");

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      {
        start: { line: 0, character: 0 },
        end: { line: 20, character: 0 }
      }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain("x: ");
    expect(labels).toContain("y: ");
  });

  it("does not emit parameter hints for arguments already passed by name", async () => {
    const source = await inlayFixture("named-arguments.input");

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      {
        start: { line: 0, character: 0 },
        end: { line: 20, character: 0 }
      }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).not.toContain("host: ");
    expect(labels).not.toContain("port: ");
  });

  it("emits hints only for positional arguments when mixed with named ones", async () => {
    const source = await inlayFixture("mixed-arguments.input");

    const session = createAnalysisSession(source);
    expect(session.ast).toBeTruthy();
    expect(session.analysis).toBeTruthy();

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      {
        start: { line: 0, character: 0 },
        end: { line: 20, character: 0 }
      }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain("host: ");
    expect(labels).not.toContain("port: ");
  });

  it("infers generic type arguments for class constructor calls", async () => {
    const source = await inlayFixture("generic-constructor.input");
    const session = createAnalysisSession(source);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));
    expect(labels).toContain(": Box<int>");
    expect(labels).toContain(": Box<string>");
  });

  it("suppresses parameter hints when parameters option is false", async () => {
    const source = await inlayFixture("parameter-setting.input");
    const session = createAnalysisSession(source);
    const range = { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } };

    const withParams = await createInlayHints(session.ast!, session.analysis!, range, {}, { parameters: true, types: false });
    const withoutParams = await createInlayHints(session.ast!, session.analysis!, range, {}, { parameters: false, types: false });

    const withLabels = withParams.map((h) => (typeof h.label === "string" ? h.label : ""));
    const withoutLabels = withoutParams.map((h) => (typeof h.label === "string" ? h.label : ""));

    expect(withLabels).toContain("a: ");
    expect(withLabels).toContain("b: ");
    expect(withoutLabels).not.toContain("a: ");
    expect(withoutLabels).not.toContain("b: ");
  });

  it("suppresses type hints when types option is false", async () => {
    const source = await inlayFixture("type-setting.input");
    const session = createAnalysisSession(source);
    const range = { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } };

    const withTypes = await createInlayHints(session.ast!, session.analysis!, range, {}, { parameters: false, types: true });
    const withoutTypes = await createInlayHints(session.ast!, session.analysis!, range, {}, { parameters: false, types: false });

    const withLabels = withTypes.map((h) => (typeof h.label === "string" ? h.label : ""));
    const withoutLabels = withoutTypes.map((h) => (typeof h.label === "string" ? h.label : ""));

    expect(withLabels.some((l) => l.startsWith(": "))).toBe(true);
    expect(withoutLabels.some((l) => l.startsWith(": "))).toBe(false);
  });

  it("keeps alias names in variable inlay hints for auto-awaited call results", async () => {
    const externalSource = dedent`
      type BufferAlias = {
        length: int
      }
      fun readFile(path: string): Promise<BufferAlias> {
      }
      `;
    const externalSession = createAnalysisSession(externalSource);
    const source = await inlayFixture("awaited-alias.input");
    const session = createAnalysisSession(source, { externalDeclarations: externalSession.ast?.body ?? [], importedSymbols: new Map([
        [
          "readFile",
          {
            type: functionType(
              [{ name: "path", type: builtinType("string") }],
              namedType("Promise", [namedType("BufferAlias")])
            ),
            displayType: "(path: string) => Promise<BufferAlias>"
          }
        ]
      ]) });
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": BufferAlias");
    expect(labels.some((label) => label.includes("length:"))).toBe(false);
  });

  it("uses resolved DOM element types for createElement variable inlay hints", async () => {
    const source = await inlayFixture("dom-element.input");
    const ambientDeclarations = (await ensureDomProgram()).body;
    const session = createAnalysisSession(source, { ambientDeclarations: ambientDeclarations });

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": HTMLCanvasElement");
    expect(labels).not.toContain(": HTMLElementTagNameMap[K]");
  });

  it("flattens promise-returning then callbacks in variable inlay hints", async () => {
    const source = await inlayFixture("promise-then.input");
    const ambientDeclarations = (await ensureDomProgram()).body;
    const session = createAnalysisSession(source, { ambientDeclarations });

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": Promise<string>");
    expect(labels).not.toContain(": Promise<Promise<string> | never>");
  });

  it("recursively unwraps auto-awaited Promise values in variable hints", async () => {
    const source = await inlayFixture("awaited-nested-promise.input");
    const session = createAnalysisSession(source);

    expect(session.semanticIssues).toEqual([]);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": string");
    expect(labels).not.toContain(": Promise<string>");
  });

  it("keeps zero-parameter catch callbacks valid in variable inlay hints", async () => {
    const source = await inlayFixture("promise-catch.input");
    const session = createAnalysisSession(source);

    expect(session.semanticIssues).toEqual([]);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": Promise<string>");
  });

  it("preserves tuple positions in Promise.allSettled variable hints", async () => {
    const source = await inlayFixture("promise-settled-tuple.input");
    const session = createAnalysisSession(source);

    expect(session.semanticIssues).toEqual([]);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": Promise<[PromiseFulfilledResult<int> | PromiseRejectedResult]>");
  });

  it("uses inferred Map entry types in Array.from variable hints", async () => {
    const source = await inlayFixture("map-entries.input");
    const session = createAnalysisSession(source);

    expect(session.semanticIssues).toEqual([]);
    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 5, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": [string, int][]");
    expect(labels).not.toContain(": [K, V][]");
  });

  it("uses default generic DOM type arguments for querySelector variable inlay hints", async () => {
    const source = await inlayFixture("query-selector-default.input");
    const ambientDeclarations = (await ensureDomProgram()).body;
    const session = createAnalysisSession(source, { ambientDeclarations: ambientDeclarations });

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": Element | null");
    expect(labels).not.toContain(": E | null");
  });

  it("preserves explicit generic DOM type arguments for querySelector variable inlay hints", async () => {
    const source = await inlayFixture("query-selector-explicit.input");
    const ambientDeclarations = (await ensureDomProgram()).body;
    const session = createAnalysisSession(source, { ambientDeclarations: ambientDeclarations });

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": HTMLDivElement | null");
  });

  it("uses the selected ambient overload return type for variable inlay hints", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-inlay-ambient-"));
    const nodeTypesDir = join(root, "node_modules", "@types", "node");
    const mainPath = join(root, "main.vx");
    const source = await inlayFixture("ambient-overloads.input");

    await mkdir(nodeTypesDir, { recursive: true });
    await writeFile(
      join(nodeTypesDir, "package.json"),
      await inlayFixture("ambient-overloads/packages/@types/node/package.json"),
      "utf8"
    );
    await writeFile(
      join(nodeTypesDir, "index.d.ts"),
      await inlayFixture("ambient-overloads/packages/@types/node/index.d.ts"),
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

    const hints = await createInlayHints(
      session.ast!,
      session.analysis!,
      { start: { line: 0, character: 0 }, end: { line: 20, character: 0 } }
    );
    const labels = hints.map((hint) => (typeof hint.label === "string" ? hint.label : ""));

    expect(labels).toContain(": NonSharedBuffer");
    expect(labels).toContain(": string");
    expect(labels.some((label) => label.includes("PathLike"))).toBe(false);
  });
});
