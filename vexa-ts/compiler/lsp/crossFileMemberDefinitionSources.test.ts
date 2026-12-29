import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { readParitySource } from "../test/parityProtocol";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { createAnalysisSession } from "./analysisSession";
import { collectImportedTypeDeclarations } from "./importedDeclarations";
import {
  resolveExtensionMemberDefinitionAcrossFiles,
  resolveNodeModulesModuleObjectMemberDefinition,
  resolveNodeModulesMemberDefinition
} from "./crossFileMemberDefinitionSources";

describe("crossFileMemberDefinitionSources", () => {
  it("resolves cross-file extension member definitions", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-member-def-src-"));
    const other = join(root, "other.vx");
    const main = join(root, "main.vx");

    const otherSource = await readParitySource("declared-member-definitions/extension/other.vx");
    const cursor = sourceWithCursor(await readParitySource("declared-member-definitions/extension/main.vx.input"));
    const mainSource = cursor.source;

    await writeFile(other, otherSource, "utf8");
    await writeFile(main, mainSource, "utf8");

    const uri = pathToFileURL(main).toString();
    const baseSession = createAnalysisSession(mainSource);
    const externalDeclarations = await collectImportedTypeDeclarations(baseSession.ast!, {
      uri,
      sourceRoots: [root]
    });
    const session = createAnalysisSession(mainSource, { externalDeclarations: externalDeclarations });

    const location = await resolveExtensionMemberDefinitionAcrossFiles({
      uri,
      line: cursor.line,
      character: cursor.character,
      session,
      sourceRoots: [root]
    }, "number", "seconds");

    expect(location).toEqual({
      uri: pathToFileURL(other).toString(),
      range: {
        start: { line: 1, character: 11 },
        end: { line: 1, character: 18 }
      }
    });
  });

  it("resolves node_modules member definitions from bare imports", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-member-def-node-"));
    const pkgDir = join(root, "node_modules", "demo-pkg");
    const main = join(root, "main.vx");
    const source = await readParitySource("declared-member-definitions/package-field/bare-import.vx");

    await mkdir(join(pkgDir, "src"), { recursive: true });
    await writeFile(join(pkgDir, "package.json"), await readParitySource("declared-member-definitions/package-field/package/package.json"), "utf8");
    await writeFile(join(pkgDir, "src", "index.d.ts"), await readParitySource("declared-member-definitions/package-field/package/src/index.d.ts"), "utf8");
    await writeFile(main, source, "utf8");

    const location = await resolveNodeModulesMemberDefinition({
      uri: pathToFileURL(main).toString(),
      line: 0,
      character: 10,
      session: createAnalysisSession(source),
      sourceRoots: [root]
    }, "Box", "value");

    expect(location?.uri).toBe(pathToFileURL(join(pkgDir, "src", "index.d.ts")).toString());
    expect(location?.range.start.line).toBe(1);
  });

  it("resolves node_modules module-object member definitions from namespace imports", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-member-def-node-module-object-"));
    const pkgDir = join(root, "node_modules", "three-like");
    const main = join(root, "main.vx");
    const cursor = sourceWithCursor(await readParitySource("declared-member-definitions/module-object/main.vx.input"));
    const source = cursor.source;

    await mkdir(pkgDir, { recursive: true });
    await writeFile(join(pkgDir, "package.json"), await readParitySource("declared-member-definitions/module-object/package/package.json"), "utf8");
    await writeFile(join(pkgDir, "index.d.ts"), await readParitySource("declared-member-definitions/module-object/package/index.d.ts"), "utf8");
    await writeFile(main, source, "utf8");

    const location = await resolveNodeModulesModuleObjectMemberDefinition({
      uri: pathToFileURL(main).toString(),
      line: cursor.line,
      character: cursor.character,
      session: createAnalysisSession(source),
      sourceRoots: [root]
    }, "THREE", "PerspectiveCamera");

    expect(location?.uri).toBe(pathToFileURL(join(pkgDir, "index.d.ts")).toString());
    expect(location?.range.start.line).toBe(0);
  });
});
