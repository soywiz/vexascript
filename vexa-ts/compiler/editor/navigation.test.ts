import { readFile } from "node:fs/promises";
import { describe, expect, it } from "../test/expect";
import { sourceWithCursor } from "../test/sourceWithCursor";
import { parseFile } from "compiler/syntax/parser";
import { tokenizeReader } from "compiler/lexer/tokenizer";
import { Analysis } from "compiler/analysis/Analysis";
import { createDefinitionLocation, createHover, resolveCursorTarget } from "./navigation";
import { createPrepareRename, createReferences, createRenameWorkspaceEdit } from "./references";

const URI = "file:///demo.vx";

function readNavigationFixture(name: string): Promise<string> {
  return readFile(new URL("../../../testFixtures/parity/navigation/" + name + ".input", import.meta.url), "utf8");
}

function analysisOf(source: string): Analysis {
  const ast = parseFile(tokenizeReader(source));
  return new Analysis(ast);
}

describe("lsp navigation", () => {
  it("hovers yield-inferred async iterator variables with their element type", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("async-iterator"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    expect(createHover(analysis, marked.line, marked.character, ast)?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nconst item: number\n```"
    });
  });

  it("hovers the generic value produced by a nullish continue guard", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("nullish-guard"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    expect(createHover(analysis, marked.line, marked.character, ast)?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nconst it: T\n```"
    });
  });

  it("resolves go-to-definition for variable usage", async () => {
    const source = await readNavigationFixture("definition");
    const analysis = analysisOf(source);

    const location = createDefinitionLocation(analysis, URI, 2, 16);
    expect(location).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 4 },
        end: { line: 0, character: 9 }
      }
    });
  });

  it("resolves base-constructor arguments to primary-constructor parameters", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("base-argument"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    expect(createDefinitionLocation(analysis, URI, marked.line, marked.character, ast)).toEqual({
      uri: URI,
      range: {
        start: { line: 1, character: 12 },
        end: { line: 1, character: 17 }
      }
    });
  });

  it("provides hover and definition for parameter references inside documentation comments", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("documentation-parameter"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character, ast);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nparameter a: Point\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 1, character: 5 },
      end: { line: 1, character: 6 }
    });

    const definition = createDefinitionLocation(analysis, URI, marked.line, marked.character, ast);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 2, character: 13 },
        end: { line: 2, character: 14 }
      }
    });
  });

  it("provides hover and definition for JSX component attributes declared by destructured props", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("jsx-prop"));
    const ast = parseFile(tokenizeReader(marked.source, { jsx: true }));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nparameter name: string\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 4, character: 19 },
      end: { line: 4, character: 23 }
    });

    const definition = createDefinitionLocation(analysis, URI, marked.line, marked.character);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 16 },
        end: { line: 0, character: 20 }
      }
    });
  });

  it("goes to the declared prop name for renamed JSX destructured props", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("jsx-renamed-prop"));
    const ast = parseFile(tokenizeReader(marked.source, { jsx: true }));
    const analysis = new Analysis(ast);

    const definition = createDefinitionLocation(analysis, URI, marked.line, marked.character);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 16 },
        end: { line: 0, character: 20 }
      }
    });
  });

  it("provides hover info for symbols and expressions", async () => {
    const source = await readNavigationFixture("expression-hover");
    const analysis = analysisOf(source);

    const symbolHover = createHover(analysis, 0, 5);
    expect(symbolHover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nlet value: number\n```"
    });

    const expressionHover = createHover(analysis, 0, 12);
    expect(expressionHover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nexpression: number\n```"
    });
  });

  it("reports member access on 'any' as expression type 'any'", async () => {
    const source = await readNavigationFixture("any-member");
    const analysis = analysisOf(source);

    const hover = createHover(analysis, 1, 18);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nexpression: any\n```"
    });
  });

  it("normalizes cursor positions through the shared cursor target resolver", async () => {
    const source = await readNavigationFixture("cursor-end");
    const analysis = analysisOf(source);

    const target = resolveCursorTarget(analysis, 0, 9);
    expect(target?.kind).toBe("analysis");
    expect(target?.character).toBe(9);

    const hover = createHover(analysis, 0, 9);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nlet value: number\n```"
    });
  });


  it("provides hover and definition for annotation applications", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("annotation"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character, ast);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nannotation JsName(const name: string)\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 2, character: 1 },
      end: { line: 2, character: 7 }
    });

    const definition = createDefinitionLocation(analysis, URI, marked.line, marked.character, ast);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 11 },
        end: { line: 0, character: 17 }
      }
    });
  });

  it("provides hover and definition for annotations applied to class members", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("annotation-member"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character, ast);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nannotation Range(const min: number, const max: number)\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 3, character: 3 },
      end: { line: 3, character: 8 }
    });

    const definition = createDefinitionLocation(analysis, URI, marked.line, marked.character, ast);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 11 },
        end: { line: 0, character: 16 }
      }
    });
  });

  it("supports references and rename for annotation declarations and uses", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("annotation-edit"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(createPrepareRename(analysis, marked.line, marked.character, ast)).toEqual({
      range: {
        start: { line: 0, character: 11 },
        end: { line: 0, character: 18 }
      },
      placeholder: "DemoTag"
    });
    expect(createReferences(analysis, URI, marked.line, marked.character, true, ast)).toEqual([
      {
        uri: URI,
        range: {
          start: { line: 0, character: 11 },
          end: { line: 0, character: 18 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 1, character: 1 },
          end: { line: 1, character: 8 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 2, character: 1 },
          end: { line: 2, character: 8 }
        }
      }
    ]);
    expect(createRenameWorkspaceEdit(analysis, URI, marked.line, marked.character, "DemoLabel", ast)).toEqual({
      changes: {
        [URI]: [
          {
            range: {
              start: { line: 0, character: 11 },
              end: { line: 0, character: 18 }
            },
            newText: "DemoLabel"
          },
          {
            range: {
              start: { line: 1, character: 1 },
              end: { line: 1, character: 8 }
            },
            newText: "DemoLabel"
          },
          {
            range: {
              start: { line: 2, character: 1 },
              end: { line: 2, character: 8 }
            },
            newText: "DemoLabel"
          }
        ]
      }
    });
  });

  it("provides class type hover for new expressions", async () => {
    const source = await readNavigationFixture("constructor-hover");
    const analysis = analysisOf(source);

    const expressionHover = createHover(analysis, 1, 9);
    expect(expressionHover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nexpression: Point\n```"
    });
  });

  it("provides hover info for angle-bracket assertion expressions", async () => {
    const source = await readNavigationFixture("assertion");
    // Angle-bracket casts are TypeScript-only (VexaScript reserves `<...>` for JSX).
    const ast = parseFile(tokenizeReader(source, { jsx: false }), { language: "typescript" });
    const analysis = new Analysis(ast);

    const expressionHover = createHover(analysis, 0, 9);
    expect(expressionHover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nexpression: string\n```"
    });
  });

  it("provides specialized generic type hover for inferred variables", async () => {
    const source = await readNavigationFixture("generic");
    const analysis = analysisOf(source);

    const symbolHover = createHover(analysis, 2, 8);
    expect(symbolHover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nconst map: Map<string, int>\n```"
    });
  });

  it("provides hover and definition for operator uses that resolve to class overloads", async () => {
    const source = await readFile(new URL("../../../testFixtures/parity/operator-navigation/instance.vx", import.meta.url), "utf8");
    const analysis = analysisOf(source);

    const hover = createHover(analysis, 8, 12);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nmethod operator+: (other: Point) => Point\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 8, character: 12 },
      end: { line: 8, character: 13 }
    });

    const definition = createDefinitionLocation(analysis, URI, 8, 12);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 11 }
      }
    });
  });

  it("provides hover and definition for extension operator uses", async () => {
    const source = await readFile(new URL("../../../testFixtures/parity/operator-navigation/extension.vx", import.meta.url), "utf8");
    const analysis = analysisOf(source);

    const hover = createHover(analysis, 7, 12);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nfunction operator+: (other: Point) => Point\n```"
    });
    expect(hover?.range).toEqual({
      start: { line: 7, character: 12 },
      end: { line: 7, character: 13 }
    });

    const definition = createDefinitionLocation(analysis, URI, 7, 12);
    expect(definition).toEqual({
      uri: URI,
      range: {
        start: { line: 1, character: 10 },
        end: { line: 1, character: 19 }
      }
    });
  });

  it("provides hover and definition for property reference fields", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("property-reference"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(createHover(analysis, marked.line, marked.character, ast)?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nlet x: number\n```"
    });

    expect(createDefinitionLocation(analysis, URI, marked.line, marked.character, ast)).toEqual({
      uri: URI,
      range: {
        start: { line: 0, character: 15 },
        end: { line: 0, character: 16 }
      }
    });
  });

  it("supports prepare rename and rename workspace edits", async () => {
    const source = await readNavigationFixture("rename");
    const analysis = analysisOf(source);

    const prepare = createPrepareRename(analysis, 1, 7);
    expect(prepare).toEqual({
      range: {
        start: { line: 1, character: 6 },
        end: { line: 1, character: 11 }
      },
      placeholder: "local"
    });

    const rename = createRenameWorkspaceEdit(analysis, URI, 1, 7, "renamed");
    expect(rename).toEqual({
      changes: {
        [URI]: [
          {
            range: {
              start: { line: 1, character: 6 },
              end: { line: 1, character: 11 }
            },
            newText: "renamed"
          },
          {
            range: {
              start: { line: 2, character: 9 },
              end: { line: 2, character: 14 }
            },
            newText: "renamed"
          }
        ]
      }
    });
  });

  it("includes documentation parameter references in find references and rename", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("documentation-edit"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    expect(createPrepareRename(analysis, marked.line, marked.character, ast)).toEqual({
      range: {
        start: { line: 1, character: 5 },
        end: { line: 1, character: 6 }
      },
      placeholder: "a"
    });

    expect(createReferences(analysis, URI, 2, 13, true, ast)).toEqual([
      {
        uri: URI,
        range: {
          start: { line: 2, character: 13 },
          end: { line: 2, character: 14 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 2, character: 55 },
          end: { line: 2, character: 56 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 2, character: 66 },
          end: { line: 2, character: 67 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 0, character: 5 },
          end: { line: 0, character: 6 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 1, character: 5 },
          end: { line: 1, character: 6 }
        }
      }
    ]);

    expect(createRenameWorkspaceEdit(analysis, URI, marked.line, marked.character, "start", ast)).toEqual({
      changes: {
        [URI]: [
          {
            range: {
              start: { line: 2, character: 13 },
              end: { line: 2, character: 14 }
            },
            newText: "start"
          },
          {
            range: {
              start: { line: 2, character: 55 },
              end: { line: 2, character: 56 }
            },
            newText: "start"
          },
          {
            range: {
              start: { line: 2, character: 66 },
              end: { line: 2, character: 67 }
            },
            newText: "start"
          },
          {
            range: {
              start: { line: 0, character: 5 },
              end: { line: 0, character: 6 }
            },
            newText: "start"
          },
          {
            range: {
              start: { line: 1, character: 5 },
              end: { line: 1, character: 6 }
            },
            newText: "start"
          }
        ]
      }
    });
  });

  it("supports rename, hover, and definition for class members", async () => {
    const source = await readNavigationFixture("class-member");
    const analysis = analysisOf(source);

    expect(createPrepareRename(analysis, 0, 18)).toEqual({
      range: {
        start: { line: 0, character: 18 },
        end: { line: 0, character: 23 }
      },
      placeholder: "value"
    });

    expect(createPrepareRename(analysis, 1, 2)).toEqual({
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 11 }
      },
      placeholder: "increment"
    });

    expect(createHover(analysis, 5, 9)?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nmethod increment: () => int\n```"
    });

    expect(createDefinitionLocation(analysis, URI, 5, 9)).toEqual({
      uri: URI,
      range: {
        start: { line: 1, character: 2 },
        end: { line: 1, character: 11 }
      }
    });

    expect(createRenameWorkspaceEdit(analysis, URI, 5, 9, "next")).toEqual({
      changes: {
        [URI]: [
          {
            range: {
              start: { line: 1, character: 2 },
              end: { line: 1, character: 11 }
            },
            newText: "next"
          },
          {
            range: {
              start: { line: 5, character: 8 },
              end: { line: 5, character: 17 }
            },
            newText: "next"
          }
        ]
      }
    });
  });

  it("supports references and rename for enum members at call sites", async () => {
    const source = await readNavigationFixture("enum-member");
    const analysis = analysisOf(source);

    expect(createReferences(analysis, URI, 1, 26, true)).toEqual([
      {
        uri: URI,
        range: {
          start: { line: 0, character: 17 },
          end: { line: 0, character: 19 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 1, character: 26 },
          end: { line: 1, character: 28 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 2, character: 22 },
          end: { line: 2, character: 24 }
        }
      }
    ]);

    expect(createRenameWorkspaceEdit(analysis, URI, 1, 26, "North")).toEqual({
      changes: {
        [URI]: [
          {
            range: {
              start: { line: 0, character: 17 },
              end: { line: 0, character: 19 }
            },
            newText: "North"
          },
          {
            range: {
              start: { line: 1, character: 26 },
              end: { line: 1, character: 28 }
            },
            newText: "North"
          },
          {
            range: {
              start: { line: 2, character: 22 },
              end: { line: 2, character: 24 }
            },
            newText: "North"
          }
        ]
      }
    });
  });

  it("returns references including declaration", async () => {
    const source = await readNavigationFixture("references-all");
    const analysis = analysisOf(source);

    const references = createReferences(analysis, URI, 2, 16, true);
    expect(references).toEqual([
      {
        uri: URI,
        range: {
          start: { line: 0, character: 4 },
          end: { line: 0, character: 9 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 2, character: 14 },
          end: { line: 2, character: 19 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 3, character: 9 },
          end: { line: 3, character: 14 }
        }
      }
    ]);
  });

  it("returns references without declaration when requested", async () => {
    const source = await readNavigationFixture("references-all");
    const analysis = analysisOf(source);

    const references = createReferences(analysis, URI, 2, 16, false);
    expect(references).toEqual([
      {
        uri: URI,
        range: {
          start: { line: 2, character: 14 },
          end: { line: 2, character: 19 }
        }
      },
      {
        uri: URI,
        range: {
          start: { line: 3, character: 9 },
          end: { line: 3, character: 14 }
        }
      }
    ]);
  });

  it("returns empty references when there is no symbol", async () => {
    const source = await readNavigationFixture("cursor-end");
    const analysis = analysisOf(source);

    expect(createReferences(analysis, URI, 0, 0, true)).toEqual([]);
  });

  it("does not allow rename for builtin symbols", async () => {
    const source = await readNavigationFixture("builtin-symbol");
    const analysis = analysisOf(source);

    expect(createPrepareRename(analysis, 0, 9)).toBeNull();
    expect(createRenameWorkspaceEdit(analysis, URI, 0, 9, "yes")).toBeNull();
  });

  it("includes triple-slash documentation in local hover", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("hover-with-docs"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character, ast);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nfunction greet: (name: string) => string\n```\n\nGreets a person by name."
    });
  });

  it("omits documentation from local hover when none is present", async () => {
    const marked = sourceWithCursor(await readNavigationFixture("hover-without-docs"));
    const ast = parseFile(tokenizeReader(marked.source));
    const analysis = new Analysis(ast);

    const hover = createHover(analysis, marked.line, marked.character, ast);
    expect(hover?.contents).toEqual({
      kind: "markdown",
      value: "```typescript\nfunction greet: (name: string) => string\n```"
    });
  });
});
