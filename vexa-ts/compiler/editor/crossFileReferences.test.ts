import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it, join, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { createAnalysisSession } from "./analysisSession";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { resolveReferencesAcrossFiles } from "./crossFileReferences";

describe("crossFileReferences", () => {
  it("resolves repeated imported argument keys once per binding, parameter and request", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-refs-"));
    const model = join(root, "model.vx");
    const client = join(root, "view.vx");
    const marked = sourceWithCursor(`export interface Account { bal^^^ance: number }
      export interface Other { balance: number }
      export function read(x: Account, y: Other) { return x.balance + y.balance }`);
    const calls = (count: number) => `import { read } from "./model"
      ${Array.from({ length: count }, () => "read({ balance: 3 }, { balance: 4 })").join("\n")}
      function other(read: (x: { balance: number }) => number) {
        return read({ balance: 1 })
      }`;
    await writeFile(model, marked.source);
    await writeFile(client, calls(1));
    const session = createAnalysisSession(marked.source);
    const search = async (count: number) => {
      const view = createAnalysisSession(calls(count));
      let lookups = 0;
      const locations = await resolveReferencesAcrossFiles({
        uri: pathToFileURL(model).toString(),
        line: marked.line, character: marked.character,
        sourceRoots: [root], session,
        getSessionForFilePath(path) {
          if (path === model) lookups++;
          return path === model ? session : view;
        }
      }, true);
      expect(locations.length).toBe(count + 2);
      return lookups;
    };
    const single = await search(1);
    expect(single > 0).toBe(true);
    expect(await search(12)).toBe(single);
  });

  it("finds references across importer files", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-refs-"));
    const fileA = join(root, "a.vx");
    const fileB = join(root, "b.vx");
    const fileC = join(root, "c.vx");

    const sourceA = await readParitySource("navigation-corpus/projects/class-references/a.vx");
    const sourceB = await readParitySource("navigation-corpus/projects/class-references/b.vx");
    const sourceC = await readParitySource("navigation-corpus/projects/class-references/c.vx");

    await writeFile(fileA, sourceA, "utf8");
    await writeFile(fileB, sourceB, "utf8");
    await writeFile(fileC, sourceC, "utf8");

    const locations = await resolveReferencesAcrossFiles(
      {
        uri: pathToFileURL(fileB).toString(),
        line: 2,
        character: 15,
        session: createAnalysisSession(sourceB),
        sourceRoots: [root]
      },
      true
    );

    expect(locations).toEqual(
      expect.arrayContaining([
        {
          uri: pathToFileURL(fileA).toString(),
          range: {
            start: { line: 0, character: 6 },
            end: { line: 0, character: 11 }
          }
        },
        {
          uri: pathToFileURL(fileB).toString(),
          range: {
            start: { line: 2, character: 13 },
            end: { line: 2, character: 18 }
          }
        },
        {
          uri: pathToFileURL(fileC).toString(),
          range: {
            start: { line: 2, character: 13 },
            end: { line: 2, character: 18 }
          }
        }
      ])
    );
  });

  it("finds member references across files from usage", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-cross-member-refs-"));
    const fileA = join(root, "world.vx");
    const fileB = join(root, "hello.vx");

    const sourceA = await readParitySource("navigation-corpus/projects/member-references/world.vx");
    const sourceB = await readParitySource("navigation-corpus/projects/member-references/hello.vx");

    await writeFile(fileA, sourceA, "utf8");
    await writeFile(fileB, sourceB, "utf8");

    const locations = await resolveReferencesAcrossFiles(
      {
        uri: pathToFileURL(fileB).toString(),
        line: 3,
        character: 8,
        session: createAnalysisSession(sourceB),
        sourceRoots: [root]
      },
      true
    );

    expect(locations).toEqual(
      expect.arrayContaining([
        {
          uri: pathToFileURL(fileA).toString(),
          range: {
            start: { line: 0, character: 20 },
            end: { line: 0, character: 21 }
          }
        },
        {
          uri: pathToFileURL(fileB).toString(),
          range: {
            start: { line: 3, character: 8 },
            end: { line: 3, character: 9 }
          }
        },
        {
          uri: pathToFileURL(fileB).toString(),
          range: {
            start: { line: 4, character: 8 },
            end: { line: 4, character: 9 }
          }
        }
      ])
    );
    expect(
      locations.some((location) =>
        location.uri === pathToFileURL(fileB).toString() &&
        location.range.start.line === 5 &&
        location.range.start.character === 8
      )
    ).toBe(false);
  });
});
