import { describe, expect, it } from "../test/expect";
import { parseFile } from "compiler/parser/parser";
import { tokenizeReader } from "compiler/parser/tokenizer";
import { findDeclarationKeywordReplacementsAtPosition } from "./keywordFixes";
import { readParitySource } from "../test/parityProtocol";

function toNames(ast: ReturnType<typeof parseFile>, line: number, char: number) {
  return findDeclarationKeywordReplacementsAtPosition(ast, line, char).map((r) => r.to);
}

describe("findDeclarationKeywordReplacementsAtPosition", () => {
  it("uses const as the default canonical immutable declaration", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/val.input")));
    const replacements = findDeclarationKeywordReplacementsAtPosition(ast, 0, 2);
    expect(replacements[0]).toEqual({
      from: "val",
      to: "const",
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }
    });
  });

  it("honors a configured canonical immutable declaration", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/configured-immutable.input")));
    expect(findDeclarationKeywordReplacementsAtPosition(ast, 0, 2, {
      immutableDeclaration: "val",
      functionDeclaration: "func"
    })[0]).toMatchObject({ from: "const", to: "val" });
  });

  it("normalizes every function declaration spelling to func by default", async () => {
    for (const keyword of ["fun", "fn", "function"] as const) {
      const ast = parseFile(tokenizeReader(await readParitySource(`declaration-keywords/${keyword}.input`)));
      expect(findDeclarationKeywordReplacementsAtPosition(ast, 0, 1)[0]).toMatchObject({
        from: keyword,
        to: "func"
      });
    }
  });

  it("honors a configured canonical function declaration", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/configured-function.input")));
    expect(findDeclarationKeywordReplacementsAtPosition(ast, 0, 1, {
      immutableDeclaration: "const",
      functionDeclaration: "fn"
    })[0]).toMatchObject({ from: "func", to: "fn" });
  });

  it("normalizes class and interface method keywords", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/methods.input")));

    expect(findDeclarationKeywordReplacementsAtPosition(ast, 1, 3)[0]).toMatchObject({
      from: "fun",
      to: "func"
    });
    expect(findDeclarationKeywordReplacementsAtPosition(ast, 4, 3)[0]).toMatchObject({
      from: "fn",
      to: "func"
    });
  });

  it("suggests let -> var (always) and let -> const (when not reassigned)", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/let.input")));
    const replacements = findDeclarationKeywordReplacementsAtPosition(ast, 0, 1);
    expect(toNames(ast, 0, 1)).toEqual(["var", "const"]);
    expect(replacements[0]).toMatchObject({ from: "let", to: "var" });
    expect(replacements[1]).toMatchObject({ from: "let", to: "const" });
  });

  it("suggests let -> var only when variable is reassigned", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/reassigned.input")));
    expect(toNames(ast, 0, 1)).toEqual(["var"]);
  });

  it("suggests let -> var only when variable is incremented/decremented", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/increment.input")));
    expect(toNames(ast, 0, 1)).toEqual(["var"]);

    const ast2 = parseFile(tokenizeReader(await readParitySource("declaration-keywords/decrement.input")));
    expect(toNames(ast2, 0, 1)).toEqual(["var"]);
  });

  it("suggests var -> const only when not reassigned", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/var.input")));
    expect(toNames(ast, 0, 1)).toEqual(["const"]);

    const astReassigned = parseFile(tokenizeReader(await readParitySource("declaration-keywords/var-reassigned.input")));
    expect(toNames(astReassigned, 0, 1)).toEqual([]);
  });

  it("suggests val -> var when val is configured as canonical", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/val.input")));
    const replacements = findDeclarationKeywordReplacementsAtPosition(ast, 0, 2, {
      immutableDeclaration: "val",
      functionDeclaration: "func"
    });
    expect(replacements).toEqual([
      {
        from: "val",
        to: "var",
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }
      }
    ]);
  });

  it("returns empty when cursor is not over a declaration keyword", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/outside.input")));
    expect(findDeclarationKeywordReplacementsAtPosition(ast, 0, 0)).toEqual([]);
  });

  it("finds declaration inside nested blocks using AST traversal", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/nested.input")));
    expect(toNames(ast, 1, 1)).toEqual(["var", "const"]);
  });

  it("finds declaration inside for initializer", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/for.input")));
    // i is reassigned via +=, so only var is suggested
    expect(toNames(ast, 0, 6)).toEqual(["var"]);
  });

  it("finds declaration inside if branches", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/if.input")));
    expect(toNames(ast, 0, 12)).toEqual(["var", "const"]);
  });

  it("finds declaration inside switch cases", async () => {
    const ast = parseFile(tokenizeReader(await readParitySource("declaration-keywords/switch.input")));
    expect(toNames(ast, 0, 23)).toEqual(["var", "const"]);
  });

  it("finds declarations nested inside lambda initializers of outer declarations", async () => {
    const source = await readParitySource("declaration-keywords/lambda.input");
    const ast = parseFile(tokenizeReader(source));
    expect(toNames(ast, 1, 3)).toEqual(["var", "const"]);
    expect(toNames(ast, 0, 1)).toEqual(["const"]);
  });

  it("suppresses the immutable suggestion for let when one of multiple declared names is reassigned", async () => {
    const source = await readParitySource("declaration-keywords/multiple-bindings.input");
    const ast = parseFile(tokenizeReader(source));
    expect(toNames(ast, 0, 1)).toEqual(["var"]);
  });
});
