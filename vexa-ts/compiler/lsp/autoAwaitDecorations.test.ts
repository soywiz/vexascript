import { describe, assert, it, join, mkdtemp, pathToFileURL, readFile, rm, tmpdir, writeFile } from "../test/expect";
import type { Range } from "vscode-languageserver/node.js";
import { createAnalysisSession } from "./analysisSession";
import { createAutoAwaitDecorations } from "./autoAwaitDecorations";
import { collectAllImportedDeclarations } from "./importedDeclarations";
import { parseSource } from "compiler/pipeline/parse";

interface AutoAwaitFixture {
  name: string;
  dependency?: string;
  ambient?: boolean;
  range?: Range;
}

const fixtureRoot = new URL("../../../testFixtures/parity/auto-await/", import.meta.url);

async function fixtureText(name: string): Promise<string> {
  return readFile(new URL(name, fixtureRoot), "utf8");
}

async function fixtureDecorations(fixture: AutoAwaitFixture) {
  const { name, dependency, ambient, range } = fixture;
  const source = await fixtureText(name + ".input");
  if (!dependency) {
    const session = createAnalysisSession(source);
    assert.ok(session.ast && session.analysis);
    return createAutoAwaitDecorations(session.ast, session.analysis, range);
  }

  const root = await mkdtemp(join(tmpdir(), "vexa-auto-await-"));
  try {
    const depPath = join(root, dependency);
    const uri = pathToFileURL(join(root, "main.vx")).toString();
    const dependencySource = await fixtureText(name + ".dependency.input");
    await writeFile(depPath, dependencySource, "utf8");
    const ambientAst = ambient ? parseSource(await fixtureText(name + ".ambient.input")).ast : undefined;
    if (ambient) assert.ok(ambientAst);
    const ambientDeclarations = ambientAst?.body ?? [];
    const base = createAnalysisSession(source, { ambientDeclarations });
    assert.ok(base.ast);
    const { importedSymbols } = await collectAllImportedDeclarations(base.ast, {
      uri,
      sourceRoots: [root],
      ...(ambient ? {
        getSessionForFilePath: (path: string) => path === depPath
          ? createAnalysisSession(dependencySource, { ambientDeclarations })
          : null
      } : {})
    });
    const session = createAnalysisSession(source, { importedSymbols, ambientDeclarations });
    assert.ok(session.ast && session.analysis);
    return createAutoAwaitDecorations(session.ast, session.analysis, range);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

async function checkFixture(fixture: AutoAwaitFixture): Promise<void> {
  const actual = await fixtureDecorations(fixture);
  const expected = JSON.parse(await fixtureText(fixture.name + ".expected"));
  assert.deepEqual(actual, expected);
}

describe("shared auto-await decorations", async () => {
  const fixtures = JSON.parse(await fixtureText("cases.json")) as AutoAwaitFixture[];
  assert.ok(fixtures.length > 0);
  for (const fixture of fixtures) {
    it(fixture.name, () => checkFixture(fixture));
  }
});

it("resolves auto-await decorations with injected ambient runtime declarations", async () => {
  const fixture = JSON.parse(await fixtureText("ambient.json")) as AutoAwaitFixture;
  await checkFixture(fixture);
});
