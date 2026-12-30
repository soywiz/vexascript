import { describe, expect, it, readFile, resolve } from "../vexa-ts/compiler/test/expect";
import {
  createBundledModuleArtifacts,
  resolveProjectForSource
} from "../vexa-ts/cli/cliShared";
import { ensureRuntimeDependencies } from "../vexa-ts/cli/deps";
import { openEntrypointInLspSession } from "./lspOpenSession";
import { sourceWithCursor } from "../vexa-ts/compiler/test/sourceWithCursor";

describe("pixi sample", () => {
  it("bundles the browser entry without diagnostics", async () => {
    const sourcePath = resolve(process.cwd(), "samples/pixi/html.vx");
    const project = await resolveProjectForSource(sourcePath);

    await ensureRuntimeDependencies(project);

    const result = await createBundledModuleArtifacts(sourcePath, "optimized", project);

    expect(result.errors).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain("pixi-ready");
    expect(result.code).toContain("Container$$addTo");
    expect(result.code).toContain("Container$$position$set");
    expect(/"@pixi\/[^"]+":null/.test(result.code)).toBe(false);
  });

  it("opens the browser entry in an LSP session without document error diagnostics", async () => {
    const sourcePath = resolve(process.cwd(), "samples/pixi/html.vx");
    const project = await resolveProjectForSource(sourcePath);

    await ensureRuntimeDependencies(project);

    const result = await openEntrypointInLspSession(sourcePath);

    const errors = [...result.documentDiagnostics, ...result.workspaceDiagnostics]
      .filter((diagnostic) => diagnostic.severity === 1);

    expect(errors).toEqual([]);
  });

  it("resolves and types implicit receiver members in the Pixi receiver block", async () => {
    const sourcePath = resolve(process.cwd(), "samples/pixi/html.vx");
    const source = await readFile(sourcePath, "utf8");
    const lines = source.split("\n");
    const receiverBlockLine = lines.findIndex((text) => text.startsWith("val orb = Graphics(). {"));
    const probeFor = (name: string) => {
      const line = lines.findIndex((text, index) => index > receiverBlockLine && text.startsWith(`    ${name}`));
      return { line, character: lines[line]!.indexOf(name) + 2 };
    };

    const result = await openEntrypointInLspSession(
      sourcePath,
      process.cwd(),
      [probeFor("circle"), probeFor("addTo"), probeFor("..addTo"), probeFor("..position")]
    );
    const firstLocation = (definition: typeof result.definitions[number]) =>
      Array.isArray(definition) ? definition[0] : definition;
    const hoverText = (index: number) => JSON.stringify(result.hovers[index]?.contents ?? "");

    expect(firstLocation(result.definitions[0])?.uri).toContain("Graphics.d.ts");
    expect(firstLocation(result.definitions[1])?.uri).toContain("samples/pixi/utils.vx");
    expect(hoverText(0)).toContain("circle");
    expect(hoverText(1)).toContain("(other: Container)");
    expect(hoverText(1)).not.toContain("unknown");
    expect(firstLocation(result.definitions[2])?.uri).toBe(firstLocation(result.definitions[1])?.uri);
    expect(hoverText(2)).toContain("addTo: (other: Container) =>");
    expect(firstLocation(result.definitions[3])?.uri).toContain("Container.d.ts");
    expect(hoverText(3)).toContain("position: ObservablePoint");
  });

  it("ranks the lowercase DOM document global above fuzzy matches", async () => {
    const sourcePath = resolve(process.cwd(), "samples/pixi/html.vx");
    const sampleRoot = resolve(process.cwd(), "samples/pixi");
    const originalSource = await readFile(sourcePath, "utf8");
    const { source, line, character } = sourceWithCursor(`${originalSource}\ndocu^^^`);

    const result = await openEntrypointInLspSession(
      sourcePath,
      sampleRoot,
      [],
      [{ line, character }],
      source
    );
    const items = result.completions[0] ?? [];
    const document = items.find((item) => item.label === "document");
    const fuzzyRuntimeMatch = items.find((item) => item.label === "decodeURI");

    expect(document).toBeDefined();
    expect(fuzzyRuntimeMatch).toBeDefined();
    expect(document!.sortText! < fuzzyRuntimeMatch!.sortText!).toBe(true);
  });
});
