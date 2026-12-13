import { describe, expect, it, join, mkdir, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { readParitySource } from "../test/parityProtocol";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { createAnalysisSession } from "./analysisSession";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { resolveContextualObjectLiteralPropertyDefinition } from "./objectLiteralCompletion";

describe("object-literal property definition through node_modules barrel", () => {
  it("lands in the source file, not the package barrel", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-objlit-barrel-"));
    const pkgDir = join(root, "node_modules", "text-pkg");
    const textDir = join(pkgDir, "text");
    await mkdir(textDir, { recursive: true });
    const fixture = "object-literal-package-definition";
    for (const file of ["package.json", "index.d.ts", "text/index.d.ts"]) {
      await writeFile(join(pkgDir, file), await readParitySource(`${fixture}/package/${file}`), "utf8");
    }

    const mainPath = join(root, "main.vx");
    const { source: mainSource, line, character } = sourceWithCursor(await readParitySource(`${fixture}/main.vx.input`));
    await writeFile(mainPath, mainSource, "utf8");

    const uri = pathToFileURL(mainPath).toString();
    const baseSession = createAnalysisSession(mainSource);
    const collected = await collectAllImportedDeclarations(baseSession.ast!, { uri, sourceRoots: [root] });
    const session = createAnalysisSession(mainSource, {
      externalDeclarations: collected.externalDeclarations,
      importedSymbols: collected.importedSymbols
    });

    const location = await resolveContextualObjectLiteralPropertyDefinition({
      uri,
      line,
      character,
      session,
      sourceRoots: [root]
    });

    // `fontSize` is declared on TextOptions in text/index.d.ts, reached through
    // the package's `export *` barrel. Definition must land in that source file,
    // not the barrel index.d.ts.
    expect(location).toBeTruthy();
    expect(location!.uri).toContain("text/index.d.ts");
  });
});
