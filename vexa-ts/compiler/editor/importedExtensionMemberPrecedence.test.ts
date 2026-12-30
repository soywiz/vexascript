import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { readParitySource } from "../test/parityProtocol";
import { sourceWithCursor } from "../test/sourceWithCursor";
import type { MemberExpression } from "compiler/syntax/ast";
import { typeToString } from "compiler/analysis/types";
import { createAnalysisSession } from "./analysisSession";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { resolveDefinitionWithLocalFallback, resolveHoverWithLocalFallback, resolveReferencesAcrossFiles } from "./crossFileNavigation";
import { findMemberExpressionAtPosition } from "./crossFileTypeResolution";
import { createSignatureHelp } from "./signatureHelp";

// Mirrors samples/pixi: a class member (Container.position from node_modules) is
// shadowed by an imported extension property (var Container.position: Vec2 in
// utils.vx). The type checker resolves the imported extension; hover/definition
// must agree instead of pointing at the node_modules class member.
async function resolvePositionMember(fixture: string) {
  const { source: mainSource, line, character } = sourceWithCursor(
    await readParitySource("extension-precedence/" + fixture + "/main.input")
  );
  const root = await mkdtemp(join(tmpdir(), "vexa-ext-precedence-"));
  const pkgDir = join(root, "node_modules", "shapes-pkg");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(
    join(pkgDir, "package.json"),
    await readParitySource("extension-precedence/packages/shapes-pkg/package.json"),
    "utf8"
  );
  await writeFile(join(pkgDir, "index.d.ts"), await readParitySource("extension-precedence/packages/shapes-pkg/index.d.ts"), "utf8");

  const extPath = join(root, "ext.vx");
  const mainPath = join(root, "main.vx");
  const extSource = await readParitySource("extension-precedence/property.vx");
  await writeFile(extPath, extSource, "utf8");
  await writeFile(mainPath, mainSource, "utf8");

  const uri = pathToFileURL(mainPath).toString();
  const extSession = createAnalysisSession(extSource);
  const baseSession = createAnalysisSession(mainSource);
  const getSessionForFilePath = (filePath: string) => {
    if (filePath === extPath) return extSession;
    if (filePath === mainPath) return baseSession;
    return null;
  };
  const collected = await collectAllImportedDeclarations(baseSession.ast!, {
    uri,
    sourceRoots: [root],
    getSessionForFilePath
  });
  const session = createAnalysisSession(mainSource, {
    externalDeclarations: collected.externalDeclarations,
    importedSymbols: collected.importedSymbols,
    invalidImportedBindings: collected.invalidImportedBindings
  });

  const context = { uri, session, sourceRoots: [root], getSessionForFilePath };

  const memberExpr = findMemberExpressionAtPosition(session.ast!, line, character) as MemberExpression | null;
  const memberType = memberExpr ? session.analysis!.getExpressionTypes().get(memberExpr) : undefined;
  const definition = await resolveDefinitionWithLocalFallback({ ...context, line, character });
  const hover = await resolveHoverWithLocalFallback({ ...context, line, character });
  const hoverValue =
    hover && typeof hover.contents === "object" && "value" in hover.contents
      ? String((hover.contents as { value: string }).value)
      : "";
  const references = await resolveReferencesAcrossFiles({ ...context, line, character }, true);

  return { extUri: pathToFileURL(extPath).toString(), memberType, definition, hoverValue, references };
}

describe("imported extension member precedence (class vs extension)", () => {
  it("keeps imported and local extension methods with the same name available by receiver type", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-ext-local-overload-"));
    const typesPath = join(root, "types.vx");
    const extPath = join(root, "ext.vx");
    const mainPath = join(root, "main.vx");
    const typesSource = await readParitySource("extension-precedence/receiver-overloads/types.vx");
    const extSource = await readParitySource("extension-precedence/receiver-overloads/ext.vx");
    const mainSource = await readParitySource("extension-precedence/receiver-overloads/main.input");
    await writeFile(typesPath, typesSource, "utf8");
    await writeFile(extPath, extSource, "utf8");
    await writeFile(mainPath, mainSource, "utf8");

    const uri = pathToFileURL(mainPath).toString();
    const typesSession = createAnalysisSession(typesSource);
    const extSession = createAnalysisSession(extSource);
    const baseSession = createAnalysisSession(mainSource);
    const getSessionForFilePath = (filePath: string) => {
      if (filePath === typesPath) return typesSession;
      if (filePath === extPath) return extSession;
      if (filePath === mainPath) return baseSession;
      return null;
    };
    const collected = await collectAllImportedDeclarations(baseSession.ast!, {
      uri,
      sourceRoots: [root],
      getSessionForFilePath
    });
    const session = createAnalysisSession(mainSource, collected);

    expect(session.semanticIssues).toEqual([]);
    const context = { uri, session, sourceRoots: [root], getSessionForFilePath };
    for (const receiver of ["ImportedTarget", "LocalTarget"]) {
      const { line, character } = sourceWithCursor(mainSource.replace(
        `addTo(${receiver}())`, `add^^^To(${receiver}())`
      ));
      const references = await resolveReferencesAcrossFiles({ ...context, line, character }, true);
      const owner = receiver === "ImportedTarget" ? pathToFileURL(extPath).toString() : uri;
      expect(references[0]?.uri).toBe(owner);
      const calls = await resolveReferencesAcrossFiles({ ...context, line, character }, false);
      expect(calls.map(ref => [ref.uri, ref.range.start.line])).toEqual([[uri, line]]);
    }
  });

  it("definition, hover, and inferred type agree on the imported extension member", async () => {
    const { extUri, memberType, definition, hoverValue, references } = await resolvePositionMember("imported-property");

    // Type checker resolves the imported extension property (string).
    expect(memberType && typeToString(memberType)).toBe("string");
    // Definition and hover must agree: the extension in ext.vx, not the class member.
    expect(definition?.uri).toBe(extUri);
    expect(hoverValue).toContain("string");
    expect(hoverValue).not.toContain("number");
    // References/rename anchor on the extension declaration too.
    expect(references.some((reference) => reference.uri === extUri)).toBe(true);
  });

  it("keeps definition/hover consistent with the type when position is not imported", async () => {
    // samples/pixi removed `position` from the import but still imports a sibling
    // (addTo/Vec2) from the same file. Selective collection means the extension is
    // NOT brought in, so the type checker resolves the class member. Definition and
    // hover must agree with that — they must not diverge to the extension.
    const { extUri, memberType, definition, hoverValue, references } = await resolvePositionMember("class-property");

    expect(memberType && typeToString(memberType)).toBe("number");
    // No divergence: definition/hover/references follow the class member the type checker used.
    expect(definition?.uri).not.toBe(extUri);
    expect(hoverValue).toContain("number");
    expect(hoverValue).not.toContain("string");
    expect(references.some((reference) => reference.uri === extUri)).toBe(false);
  });

  it("agrees on the extension member through a cascade assignment (..position)", async () => {
    const { extUri, definition } = await resolvePositionMember("cascade-write");

    expect(definition?.uri).toBe(extUri);
  });

  it("shows the imported extension method's signature, not the shadowed class method", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-ext-sig-"));
    const boxPath = join(root, "box.vx");
    const extPath = join(root, "ext.vx");
    const mainPath = join(root, "main.vx");
    const boxSource = await readParitySource("extension-precedence/imported-method/box.vx");
    const extSource = await readParitySource("extension-precedence/imported-method/ext.vx");
    const { source: mainSource, line, character } = sourceWithCursor(
      await readParitySource("extension-precedence/imported-method/main.input")
    );
    await writeFile(boxPath, boxSource, "utf8");
    await writeFile(extPath, extSource, "utf8");
    await writeFile(mainPath, mainSource, "utf8");

    const uri = pathToFileURL(mainPath).toString();
    const boxSession = createAnalysisSession(boxSource);
    const extSession = createAnalysisSession(extSource);
    const baseSession = createAnalysisSession(mainSource);
    const getSessionForFilePath = (filePath: string) => {
      if (filePath === boxPath) return boxSession;
      if (filePath === extPath) return extSession;
      if (filePath === mainPath) return baseSession;
      return null;
    };
    const collected = await collectAllImportedDeclarations(baseSession.ast!, { uri, sourceRoots: [root], getSessionForFilePath });
    const session = createAnalysisSession(mainSource, {
      externalDeclarations: collected.externalDeclarations,
      importedSymbols: collected.importedSymbols,
      invalidImportedBindings: collected.invalidImportedBindings
    });

    const help = await createSignatureHelp(session.ast!, session.analysis!, line, character, {
      uri,
      sourceRoots: [root],
      getSessionForFilePath,
      externalDeclarations: collected.externalDeclarations
    });
    const labels = help?.signatures.map((signature) => signature.label) ?? [];

    // The extension shadows the class method, so signature help shows the
    // extension's signature (string param), not the class method's (number).
    expect(labels.some((label) => label.includes("label: string"))).toBe(true);
    expect(labels.some((label) => label.includes("n: number"))).toBe(false);
  });
});
