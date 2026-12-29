import { Analysis } from "compiler/analysis/Analysis";
import { parseFile } from "compiler/parser/parser";
import { tokenizeReader } from "compiler/parser/tokenizer";
import { describe, expect, it } from "../test/expect";
import { readSemanticTokenFixture } from "../test/semanticTokenFixtures";
import { createAnalysisSession } from "./analysisSession";
import {
  createSemanticTokens,
  DEPRECATED_TOKEN_MODIFIER,
  semanticTokenRangeKey,
  VEXA_SEMANTIC_TOKENS_LEGEND
} from "./semanticTokens";

interface DecodedToken {
  line: number;
  character: number;
  length: number;
  tokenType: string;
  tokenModifiers: string[];
  lexeme: string;
}

function decodeTokens(source: string, data: number[]): DecodedToken[] {
  const lines = source.split("\n");
  const decoded: DecodedToken[] = [];
  let line = 0;
  let character = 0;

  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i]!;
    if (data[i] === 0) {
      character += data[i + 1]!;
    } else {
      character = data[i + 1]!;
    }

    const length = data[i + 2]!;
    const tokenTypeIndex = data[i + 3]!;
    const tokenType = VEXA_SEMANTIC_TOKENS_LEGEND.tokenTypes[tokenTypeIndex] ?? "unknown";
    const tokenModifierBits = data[i + 4]!;
    const tokenModifiers = VEXA_SEMANTIC_TOKENS_LEGEND.tokenModifiers.filter((_, index) =>
      (tokenModifierBits & (1 << index)) !== 0
    );
    const lineText = lines[line] ?? "";
    const lexeme = lineText.slice(character, character + length);
    decoded.push({
      line,
      character,
      length,
      tokenType,
      tokenModifiers,
      lexeme
    });
  }

  return decoded;
}

describe("semantic tokens", () => {
  it("continues highlighting declarations after multiline self-closing JSX", async () => {
    const source = await readSemanticTokenFixture("jsx-multiline.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "export" && token.line === 10 && token.tokenType === "keywordType")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "func" && token.line === 10 && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "FilterControls" && token.tokenType === "function")).toBe(true);
  });

  it("keeps semantic colors after an unclosed nested JSX element", async () => {
    const source = await readSemanticTokenFixture("jsx-recovery.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "Later" && token.tokenType === "function")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "compute" && token.tokenType === "function")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "value" && token.line === 10 && token.tokenType === "variable")).toBe(true);
  });

  it("preserves JSX-specific attribute and string colors after semantic tokens arrive", async () => {
    const source = await readSemanticTokenFixture("jsx-attributes.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    for (const attribute of ["class", "aria-label", "disabled", "onInput"]) {
      expect(decoded.some((token) => token.lexeme === attribute && token.tokenType === "jsxAttribute")).toBe(true);
    }
    for (const string of ['"field"', '"Task"']) {
      expect(decoded.some((token) => token.lexeme === string && token.tokenType === "stringLiteral")).toBe(true);
    }
  });

  it("distinguishes JSX component references from intrinsic tags", async () => {
    const source = await readSemanticTokenFixture("jsx-components.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.filter((token) => token.lexeme === "Fragment" && token.tokenType === "function").length).toBe(2);
    expect(decoded.filter((token) => token.lexeme === "Widget" && token.tokenType === "function").length).toBe(1);
    expect(decoded.some((token) => token.lexeme === "div" && token.tokenType === "function")).toBe(false);
  });

  it("visits iterator, iterable, and result expressions in array comprehensions", async () => {
    const source = await readSemanticTokenFixture("comprehension.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "value" && token.tokenType === "variable")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "toString" && token.tokenType === "method")).toBe(true);
  });

  it("highlights valid character literals as numbers and invalid ones as strings", async () => {
    const source = await readSemanticTokenFixture("character-literals.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "#'a'" && token.tokenType === "number")).toBe(true);
    expect(decoded.some((token) => token.lexeme === '#"aaa"' && token.tokenType === "string")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "'a'" && token.tokenType === "string")).toBe(true);
  });

  it("keeps regular-expression literals distinct from strings", async () => {
    const source = await readSemanticTokenFixture("regexp.input");
    const decoded = decodeTokens(source, createSemanticTokens({ text: source }).data);

    expect(decoded.some((token) => token.lexeme === "user-" && token.tokenType === "regexp")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "/^user-[0-9]+$/i" && token.tokenType === "string")).toBe(false);
  });

  it("colors regular-expression syntax parts separately", async () => {
    const source = await readSemanticTokenFixture("regexp-parts.input");
    const decoded = decodeTokens(source, createSemanticTokens({ text: source }).data);

    for (const [lexeme, tokenType] of [["^", "regexpSpecial"], ["+", "regexpSpecial"], ["$", "regexpSpecial"], ["\\d", "regexpEscape"], ["\\.", "regexpEscape"]]) {
      expect(decoded.some((token) => token.lexeme === lexeme && token.tokenType === tokenType)).toBe(true);
    }
    expect(decoded.some((token) => token.lexeme === "[0-9]" && token.tokenType === "regexpCharacterClass")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "i" && token.tokenType === "regexpFlag")).toBe(true);
  });

  it("highlights VexaScript matcher keywords and arrow operators", async () => {
    const source = await readSemanticTokenFixture("match-control.input");
    const decoded = decodeTokens(source, createSemanticTokens({ text: source }).data);

    for (const keyword of ["match", "and"]) {
      expect(decoded.some((token) => token.lexeme === keyword && token.tokenType === "keywordControl")).toBe(true);
    }
    for (const operator of ["->", ">=", "<"]) {
      expect(decoded.some((token) => token.lexeme === operator && token.tokenType === "operator")).toBe(true);
    }
  });

  it("highlights control-flow keywords nested inside expressions", async () => {
    const source = await readSemanticTokenFixture("nested-control.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    for (const keyword of ["throw", "return", "if", "continue", "break"]) {
      expect(decoded.some((token) => token.lexeme === keyword && token.tokenType === "keywordControl")).toBe(true);
    }
  });

  it("highlights debugger as a keyword", async () => {
    const source = await readSemanticTokenFixture("debugger.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });

    const decoded = decodeTokens(source, semantic.data);
    expect(decoded.some((token) => token.lexeme === "debugger" && token.tokenType === "keywordControl")).toBe(true);
  });

  it("highlights constructor parameter properties as properties", async () => {
    const source = await readSemanticTokenFixture("constructor-properties.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({ text: source, ast: session.ast, analysis: session.analysis });
    const decoded = decodeTokens(source, semantic.data);
    const id = decoded.find((token) => token.lexeme === "id");
    const age = decoded.find((token) => token.lexeme === "age");

    expect(id?.tokenType).toBe("property");
    expect(age?.tokenType).toBe("parameter");
  });

  it("highlights primary constructor property modifiers and names", async () => {
    const source = await readSemanticTokenFixture("primary-constructor.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({ text: source, ast: session.ast, analysis: session.analysis });
    const decoded = decodeTokens(source, semantic.data);

    for (const modifier of ["private", "val", "public", "readonly", "const"]) {
      expect(decoded.some((token) => token.lexeme === modifier && token.tokenType === "keywordModifier")).toBe(true);
    }
    expect(decoded.filter((token) => token.lexeme === "secret" || token.lexeme === "id")
      .every((token) => token.tokenType === "property")).toBe(true);
  });

  it("highlights angle-bracket assertion type names", async () => {
    const source = await readSemanticTokenFixture("angle-assertion.input");
    // Angle-bracket casts are TypeScript-only (VexaScript reserves `<...>` for JSX).
    const ast = parseFile(tokenizeReader(source, { jsx: false }), { language: "typescript" });
    const analysis = new Analysis(ast);
    const semantic = createSemanticTokens({
      text: source,
      ast,
      analysis,
      jsx: false
    });

    const decoded = decodeTokens(source, semantic.data);
    expect(decoded.some((token) => token.lexeme === "Point" && token.tokenType === "type")).toBe(true);
  });

  it("splits semantic keyword families for declarations, callables, types, and control flow", async () => {
    const source = await readSemanticTokenFixture("keyword-families.input");

    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });

    const decoded = decodeTokens(source, semantic.data);
    const byPosition = new Map(
      decoded.map((token) => [`${token.line}:${token.character}`, token.tokenType])
    );

    expect(byPosition.get("0:0")).toBe("keywordType");
    expect(byPosition.get("0:8")).toBe("keywordType");
    expect(byPosition.get("3:0")).toBe("keywordType");
    expect(byPosition.get("3:8")).toBe("keywordModifier");
    expect(decoded.some((token) => token.lexeme === "infer" && token.tokenType === "keywordType")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "keyof" && token.tokenType === "keywordType")).toBe(true);
    expect(byPosition.get("5:0")).toBe("keywordControl");
    expect(byPosition.get("5:8")).toBe("keywordControl");
    expect(byPosition.get("6:2")).toBe("keywordControl");
    expect(byPosition.get("8:2")).toBe("keywordControl");
  });

  it("highlights type in exported type aliases as a type keyword", async () => {
    const source = await readSemanticTokenFixture("exported-type.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "type" && token.tokenType === "keywordType")).toBe(true);
  });

  it("highlights class modifiers as keywords so semantic tokens do not gray them out", async () => {
    const source = await readSemanticTokenFixture("class-modifiers.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });

    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "static" && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "private" && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "val" && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "init" && token.tokenType === "keywordModifier")).toBe(true);
  });

  it("highlights this and super as receiver keywords instead of variables", async () => {
    const source = await readSemanticTokenFixture("receiver-keywords.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded.some((token) => token.lexeme === "this" && token.tokenType === "keyword")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "super" && token.tokenType === "keyword")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "this" && token.tokenType === "variable")).toBe(false);
  });

  it("highlights var! as one semantic keyword token", async () => {
    const source = await readSemanticTokenFixture("unchecked-field.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    }).data);

    expect(decoded).toContainEqual(expect.objectContaining({
      lexeme: "var!",
      length: 4,
      tokenType: "keywordModifier"
    }));
    expect(decoded.some((token) => token.lexeme === "!")).toBe(false);
  });

  it("highlights operators and primitive literals", async () => {
    const source = await readSemanticTokenFixture("operator-tokens.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "+" && token.tokenType === "operator")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "+=" && token.tokenType === "operator")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "1" && token.tokenType === "number")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "2" && token.tokenType === "number")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "a" && token.tokenType === "regexp")).toBe(
      true
    );
  });

  it("highlights annotation names without swallowing annotation arguments", async () => {
    const source = await readSemanticTokenFixture("annotations.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "Description" && token.tokenType === "annotation")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "Range" && token.tokenType === "annotation")).toBe(true);
    expect(decoded.some((token) => token.lexeme === '"Multiplier applied by the script."' && token.tokenType === "string")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "0.1" && token.tokenType === "number")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "10.0" && token.tokenType === "number")).toBe(true);
  });

  it("highlights chain expression members like ordinary member accesses", async () => {
    const source = await readSemanticTokenFixture("chains.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === ".." && token.tokenType === "operator")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "addTo" && token.tokenType === "method")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "point" && token.tokenType === "property")).toBe(true);
  });

  it("highlights object methods and their parameters", async () => {
    const source = await readSemanticTokenFixture("object-methods.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "add" && token.tokenType === "method")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "a" && token.tokenType === "parameter")).toBe(true);
  });

  it("highlights expanded import bindings", async () => {
    const source = await readSemanticTokenFixture("expanded-imports.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "React" && token.tokenType === "variable")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "useState" && token.tokenType === "variable")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "useLocalState" && token.tokenType === "variable")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "fs" && token.tokenType === "namespace")).toBe(true);
  });

  it("highlights constructor calls, methods, properties, and type-only imports distinctly", async () => {
    const source = await readSemanticTokenFixture("constructor-calls.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "Application" && token.tokenType === "class")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "Graphics" && token.tokenType === "class")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "Point" && token.tokenType === "type")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "init" && token.tokenType === "method")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "renderer" && token.tokenType === "property")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "resize" && token.tokenType === "method")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "position" && token.tokenType === "property")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "addChild" && token.tokenType === "method")).toBe(true);
  });

  it("emits deprecated token modifiers for matching token ranges", async () => {
    const source = await readSemanticTokenFixture("deprecated-injected.input");
    const session = createAnalysisSession(source);
    const deprecatedRangeKey = semanticTokenRangeKey({
      start: { offset: "value.".length, line: 0, column: "value.".length },
      end: { offset: "value.oldMethod".length, line: 0, column: "value.oldMethod".length }
    });
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis,
      tokenModifiersByRangeKey: new Map([[deprecatedRangeKey, DEPRECATED_TOKEN_MODIFIER]])
    });
    const decoded = decodeTokens(source, semantic.data);
    const token = decoded.find((item) => item.lexeme === "oldMethod");

    expect(VEXA_SEMANTIC_TOKENS_LEGEND.tokenModifiers).toEqual(["deprecated"]);
    expect(token?.tokenModifiers).toContain("deprecated");
  });

  it("highlights ambient namespace paths and parsed body declarations", async () => {
    const source = await readSemanticTokenFixture("ambient-namespace.input");
    const ast = parseFile(tokenizeReader(source), { language: "typescript" });
    const semantic = createSemanticTokens({ text: source, ast, analysis: new Analysis(ast), jsx: false });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.filter((token) => token.tokenType === "namespace").map((token) => token.lexeme)).toEqual(["Company", "Tools"]);
    expect(decoded.some((token) => token.lexeme === "version" && token.tokenType === "variable")).toBe(true);
  });

  it("highlights exported ambient declarations", async () => {
    const source = await readSemanticTokenFixture("ambient-export.input");
    const ast = parseFile(tokenizeReader(source), { language: "typescript" });
    const semantic = createSemanticTokens({ text: source, ast, analysis: new Analysis(ast) });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "Id" && token.tokenType === "type")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "read" && token.tokenType === "function")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "id" && token.tokenType === "parameter")).toBe(true);
  });

  it("highlights export-as-namespace names as namespaces", async () => {
    const source = await readSemanticTokenFixture("export-as-namespace.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "MyLib" && token.tokenType === "namespace")).toBe(true);
  });

  it("supports range requests", async () => {
    const source = await readSemanticTokenFixture("range.input");

    const semantic = createSemanticTokens({
      text: source,
      range: {
        start: { line: 1, character: 0 },
        end: { line: 3, character: 0 }
      }
    });
    const decoded = decodeTokens(source, semantic.data);
    const lexemes = decoded.map((token) => token.lexeme);

    expect(lexemes).toContain("case");
    expect(lexemes).toContain("break");
    expect(lexemes).not.toContain("switch");
    expect(lexemes).not.toContain("default");
  });

  it("does not fail with parser errors", async () => {
    const source = await readSemanticTokenFixture("parser-errors.input");
    const session = createAnalysisSession(source);

    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "declare" && token.tokenType === "keywordType")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "class" && token.tokenType === "keywordType")).toBe(
      true
    );
    expect(decoded.some((token) => token.lexeme === "switch" && token.tokenType === "keywordControl")).toBe(
      true
    );
  });

  it("highlights soft class keywords extends/implements/override", async () => {
    const source = await readSemanticTokenFixture("class-heritage.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "extends" && token.tokenType === "keywordType")).toBe(
      true
    );
    expect(
      decoded.some((token) => token.lexeme === "implements" && token.tokenType === "keywordType")
    ).toBe(true);
    expect(
      decoded.some((token) => token.lexeme === "override" && token.tokenType === "keywordType")
    ).toBe(true);
  });

  it("highlights interface as keyword", async () => {
    const source = await readSemanticTokenFixture("interface.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(
      decoded.some((token) => token.lexeme === "interface" && token.tokenType === "keywordType")
    ).toBe(true);
  });

  it("highlights annotation and enum declaration keywords as type keywords", async () => {
    const source = await readSemanticTokenFixture("annotation-and-enum.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "annotation" && token.tokenType === "keywordType")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "enum" && token.tokenType === "keywordType")).toBe(true);
  });

  it("highlights every function declaration spelling like a declaration modifier", async () => {
    const source = await readSemanticTokenFixture("function-spellings.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({
      text: source,
      ast: session.ast,
      analysis: session.analysis
    });
    const decoded = decodeTokens(source, semantic.data);

    expect(decoded.some((token) => token.lexeme === "class" && token.tokenType === "keywordType")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "fun" && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "fn" && token.tokenType === "keywordModifier")).toBe(true);
    expect(decoded.some((token) => token.lexeme === "func" && token.tokenType === "keywordModifier")).toBe(true);
  });
  it("highlights identifiers introduced by destructuring as variables", async () => {
    const source = await readSemanticTokenFixture("destructured-variables.input");
    const session = createAnalysisSession(source);
    const semantic = createSemanticTokens({ text: source, ast: session.ast, analysis: session.analysis });
    const decoded = decodeTokens(source, semantic.data);

    for (const name of ["target", "value", "rest", "first", "tail"]) {
      expect(decoded.some((token) => token.lexeme === name && token.tokenType === "variable")).toBe(true);
    }
    expect(decoded.some((token) => token.lexeme === "source" && token.tokenType === "property")).toBe(true);
  });

});

describe("destructured parameter semantic tokens", () => {
  it("highlights introduced names as parameters and property keys as properties", async () => {
    const source = await readSemanticTokenFixture("destructured-parameters.input");
    const session = createAnalysisSession(source);
    const decoded = decodeTokens(source, createSemanticTokens({ text: source, ast: session.ast, analysis: session.analysis }).data);
    for (const name of ["target", "value", "rest", "first", "tail"]) {
      expect(decoded.some((token) => token.lexeme === name && token.tokenType === "parameter")).toBe(true);
    }
    expect(decoded.some((token) => token.lexeme === "source" && token.tokenType === "property")).toBe(true);
  });
});
