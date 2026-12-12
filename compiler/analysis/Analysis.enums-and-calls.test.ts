import { readSemanticFixtureSource } from "../test/semanticFixtures";
import { describe, expect, it } from "../test/expect";
import { parseFile } from "compiler/parser/parser";
import { tokenizeReader } from "compiler/parser/tokenizer";
import { Analysis } from "./Analysis";
import type { AnalysisSymbol } from "./Analysis";
import { namedType } from "./types";
import dedent from "compiler/utils/dedent";
import { parseSource } from "../pipeline/parse";
import { sourceWithCursor } from "../test/sourceWithCursor";

function symbolsOfVisibleSymbolsAt(source: string, line: number, character: number): Map<string, AnalysisSymbol> {
  const ast = parseFile(tokenizeReader(source));
  const analysis = new Analysis(ast);
  return new Map(analysis.getVisibleSymbolsAt(line, character).map((symbol) => [symbol.name, symbol]));
}

describe("enum semantic analysis", () => {
  it("binds enum declarations and resolves enum member access", async () => {
    const source = await readSemanticFixtureSource("binds-enum-declarations-and-resolves-enum-member-access");
    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    const visible = symbolsOfVisibleSymbolsAt(source, 1, 4);
    expect(visible.get("Direction")?.valueType).toBe("Direction");
  });

  it("reports unknown enum members and invalid initializer types", () => {
    const ast = parseFile(tokenizeReader('enum Direction { Up = true }\nlet value = Direction.Missing'));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Enum member 'Up' initializer must be assignable to int or string");
    expect(messages).toContain("Property 'Missing' does not exist on type 'Direction'");
  });

  it("treats imported enum names as enum objects for member access", () => {
    const externalDeclarations = parseFile(tokenizeReader("export enum Color { Red, Green, Blue }")).body;
    const source = 'import { Color } from "./colors"\nlet chosen = Color.Red\nlet missing = Color.Nope\n';
    const analysis = new Analysis(parseFile(tokenizeReader(source)), {
      externalDeclarations,
      importedSymbols: new Map([["Color", { type: namedType("Color") }]])
    });
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Property 'Nope' does not exist on type 'Color'");
    expect(messages.filter((message) => message.includes("'Red'"))).toEqual([]);
  });

  it("distinguishes enum name lookups, literal-value lookups, and enum-value lookups", async () => {
    const source = await readSemanticFixtureSource("distinguishes-enum-name-lookups-literal-value-lookups-and-enum-value-lookups");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const visible = symbolsOfVisibleSymbolsAt(source, 6, 4);

    expect(analysis.getIssues()).toEqual([]);
    expect(visible.get("byName")?.valueType).toBe("Direction");
    expect(visible.get("byNumericLiteral")?.valueType).toBe("Direction?");
    expect(visible.get("byEnumValue")?.valueType).toBe("int");
    expect(visible.get("stringByName")?.valueType).toBe("Label");
    expect(visible.get("stringByValue")?.valueType).toBe("Label");
    expect(visible.get("stringByEnumValue")?.valueType).toBe("string");
  });

  it("reports duplicate variable declarations in the same scope", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      let value = 1
      let value = 2
    `)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Duplicate declaration of 'value'");
  });

  it("reports duplicate top-level function signatures in the same file", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      fun example(value: int): string { return "a" }
      fun example(value: int): string { return "b" }
    `)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Duplicate function signature for 'example'");
  });

  it("reports duplicate when async and sync functions share the same effective signature", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      async fun demo(): Promise<int> { return 1 }
      sync fun demo(): int { return 2 }
    `)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Duplicate function signature for 'demo'");
  });

  it("still allows overloaded top-level functions with different parameter signatures", async () => {
    const analysis = new Analysis(parseFile(tokenizeReader(await readSemanticFixtureSource("still-allows-overloaded-top-level-functions-with-different-parameter-signatures"))));

    expect(analysis.getIssues()).toEqual([]);
  });

  it("does not allow enum-member chaining on enum values", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      enum StrEnum { ADA = "ADA", CPP = "CPP" }
      let value = StrEnum.CPP
      let invalid = value.ADA
    `)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain(
      "Property 'ADA' does not exist on type 'StrEnum'"
    );
  });

  it("supports bitwise operators on int-backed enum values and enum computed members", async () => {
    const source = await readSemanticFixtureSource("supports-bitwise-operators-on-int-backed-enum-values-and-enum-computed-members");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const visible = symbolsOfVisibleSymbolsAt(source, 10, 4);

    expect(analysis.getIssues()).toEqual([]);
    expect(visible.get("combined")?.valueType).toBe("int");
    expect(visible.get("reverseLookup")?.valueType).toBe("int");
    expect(visible.get("computedReverseLookup")?.valueType).toBe("int");
  });

  it("keeps TypeScript enum initializers on TypeScript number semantics", () => {
    const source = "enum Direction { North = 1, South = 2 }";
    const ast = parseFile(tokenizeReader(source, { language: "typescript" }), { language: "typescript" });
    const analysis = new Analysis(ast, { language: "typescript" });

    expect(analysis.getIssues()).toEqual([]);
  });

  it("requires an initializer after a non-numeric-constant enum member", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      enum Bad {
        A = "value",
        B,
      }
    `)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain(
      "Enum member 'B' must have an initializer because the previous member is not a numeric constant"
    );
  });
  it("resolves unqualified members inside classes and extension members", async () => {
    const source = await readSemanticFixtureSource("resolves-unqualified-members-inside-classes-and-extension-members");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues()).toEqual([]);
  });

  it("checks extension properties only when declared or imported", async () => {
    const missing = new Analysis(parseFile(tokenizeReader("val duration = 10.milliseconds")));
    expect(missing.getIssues().map((issue) => issue.message)).toContain(
      "Property 'milliseconds' does not exist on type 'number'"
    );

    const local = new Analysis(parseFile(tokenizeReader(
      await readSemanticFixtureSource("checks-extension-properties-only-when-declared-or-imported")
    )));
    expect(local.getIssues()).toEqual([]);

    const imported = new Analysis(parseFile(tokenizeReader(
      await readSemanticFixtureSource("checks-extension-properties-only-when-declared-or-imported-2")
    )));
    expect(imported.getIssues()).toEqual([]);
  });

  it("resolves generic extension methods and properties on Array receivers", async () => {
    const analysis = new Analysis(parseFile(tokenizeReader(await readSemanticFixtureSource("resolves-generic-extension-methods-and-properties-on-array-receivers"))));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("resolves generic extension methods and properties on array shorthand receivers", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      fun <T> T[].second(): T { return this[1] }
      val <T> T[].firstItem: T => this[0]
      let xs: int[] = [10i, 20i, 30i]
      let first: int = xs.firstItem
      let value: int = xs.second()
    `.trimEnd())));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("resolves implicit and labeled members in nested receiver lambdas", async () => {
    const analysis = new Analysis(parseFile(tokenizeReader(await readSemanticFixtureSource("resolves-implicit-and-labeled-members-in-nested-receiver-lambdas"))));

    expect(analysis.getIssues()).toEqual([]);
  });

  it("treats a receiver function as the equivalent first-argument function type", () => {
    const analysis = new Analysis(parseFile(tokenizeReader(dedent`
      class A(var value: number)
      class B(val delta: number)
      fun takesReceiver(callback: A.(B) -> void): void {}
      fun takesPlain(callback: (A, B) -> void): void {}
      val receiver: A.(B) -> void = { b -> value += b.delta }
      val plain: (A, B) -> void = { a, b -> a.value += b.delta }
      takesPlain(receiver)
      takesReceiver(plain)
    `.trimEnd())));

    expect(analysis.getIssues()).toEqual([]);
  });

  it("types implicit it as the first visible receiver-function argument", () => {
    const marked = sourceWithCursor(dedent`
      class Counter(var value: int)
      fun <T> T.applyWithValue(block: T.(amount: int) -> void): T {
        block(this, 10i)
        return this
      }
      Counter(1i).applyWithValue { value += ^^^it * 2i }
    `.trimEnd());
    const analysis = new Analysis(parseFile(tokenizeReader(marked.source)));

    expect(analysis.getIssues()).toEqual([]);
    expect(analysis.getHoverAt(marked.line, marked.character)?.contents).toContain("parameter it: int");
  });

  it("checks explicit type annotations on extension properties", async () => {
    const ok = new Analysis(parseFile(tokenizeReader(await readSemanticFixtureSource("checks-explicit-type-annotations-on-extension-properties"))));
    expect(ok.getIssues()).toEqual([]);

    const mismatch = new Analysis(parseFile(tokenizeReader(dedent`
      class Duration(val value: number)
      val number.milliseconds: Duration => this
    `.trimEnd())));
    expect(mismatch.getIssues().map((issue) => issue.message)).toContain(
      "Type 'number' is not assignable to type 'Duration'"
    );
  });

  it("prefers concrete member properties over same-named extension properties", async () => {
    const source = await readSemanticFixtureSource("prefers-concrete-member-properties-over-same-named-extension-properties");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const symbols = new Map(analysis.getVisibleSymbolsAt(5, 8).map((symbol) => [symbol.name, symbol]));

    expect(analysis.getIssues()).toEqual([]);
    expect(symbols.get("scalar")?.valueType).toBe("number");
  });

  it("infers number for mixed int and number multiplication", async () => {
    const source = await readSemanticFixtureSource("infers-number-for-mixed-int-and-number-multiplication");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const symbols = new Map(analysis.getVisibleSymbolsAt(3, 0).map((symbol) => [symbol.name, symbol]));

    expect(analysis.getIssues()).toEqual([]);
    expect(symbols.get("leftMixed")?.valueType).toBe("number");
    expect(symbols.get("rightMixed")?.valueType).toBe("number");
  });

  it("uses TypeScript number literals and explicit int-producing syntax", async () => {
    const source = await readSemanticFixtureSource("uses-typescript-number-literals-and-explicit-int-producing-syntax");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const symbols = new Map(analysis.getVisibleSymbolsAt(4, 0).map((symbol) => [symbol.name, symbol]));

    expect(analysis.getIssues()).toEqual([]);
    expect(symbols.get("plain")?.valueType).toBe("number");
    expect(symbols.get("explicit")?.valueType).toBe("int");
    expect(symbols.get("ratio")?.valueType).toBe("number");
    expect(symbols.get("quotient")?.valueType).toBe("int");
    expect(symbols.get("converted")?.valueType).toBe("int");
  });

  it("requires explicit conversion from number literals and expressions to int", () => {
    const source = dedent`
      fun consume(value: int): void {}
      let literal: int = 10
      let decimal: int = 10.0
      let expression: int = 5 + 5
      consume(10)
    `;
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'number' is not assignable to type 'int'");
    expect(messages).toContain("Argument 1 of type 'number' is not assignable to parameter 'value' of type 'int'");
    expect(messages.filter((message) => message === "Type 'number' is not assignable to type 'int'")).toHaveLength(3);
  });


  it("contextually interprets ambiguous brace arguments as lambdas or object literals", () => {
    const source = dedent`
      interface Options { it: int }
      declare function transform(fn: (value: int) => int): int
      declare function consume(options: Options): int
      let it = 4i
      let doubled = transform({ it })
      let incremented = transform({ value -> value + 1i })
      let consumed = consume({ it })
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("accepts brace lambdas in ordinary expression positions", async () => {
    const source = await readSemanticFixtureSource("accepts-brace-lambdas-in-ordinary-expression-positions");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("accepts receiver blocks after direct non-null assertions", async () => {
    const analysis = new Analysis(parseFile(tokenizeReader(await readSemanticFixtureSource("accepts-receiver-blocks-after-direct-non-null-assertions"))));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("smart-casts identifiers in if and else branches for type and range checks", () => {
    const source = dedent`
      class Cat { meow(): int { return 1i } }
      class Dog { bark(): int { return 2i } }
      fun speak(value: Cat | Dog) {
        if (value is Cat) { value.meow() } else { value.bark() }
        if (value instanceof Dog) { value.bark() } else { value.meow() }
      }
      fun classify(value: string | int) {
        if (value in 0 ... 10) { let numberValue: int = value } else { let textValue: string = value }
      }
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues()).toEqual([]);
  });

  it("smart-casts identifiers for 'is' checks when accessing narrowed members", async () => {
    const source = await readSemanticFixtureSource("smart-casts-identifiers-for-is-checks-when-accessing-narrowed-members");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message === "Property 'operator' does not exist on type 'UnaryExpr'")).toBe(false);
    expect(messages.some((message) => message === "Property 'operand' does not exist on type 'UnaryExpr'")).toBe(false);
  });

  it("smart-casts identifiers for 'instanceof' checks when accessing narrowed members", async () => {
    const source = await readSemanticFixtureSource("smart-casts-identifiers-for-instanceof-checks-when-accessing-narrowed-members");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message === "Property 'operator' does not exist on type 'UnaryExpr'")).toBe(false);
    expect(messages.some((message) => message === "Property 'operand' does not exist on type 'UnaryExpr'")).toBe(false);
  });

  it("smart-casts stable member expressions for 'instanceof' checks", async () => {
    const source = await readSemanticFixtureSource("smart-casts-stable-member-expressions-for-instanceof-checks");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("smart-casts instanceof operands in logical and conditional expressions", async () => {
    const source = await readSemanticFixtureSource("smart-casts-instanceof-operands-in-logical-and-conditional-expressions");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("preserves outer smart-casts inside nested conditional blocks", async () => {
    const source = await readSemanticFixtureSource("preserves-outer-smart-casts-inside-nested-conditional-blocks");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message === "Property 'operator' does not exist on type 'UnaryExpr'")).toBe(false);
    expect(messages.some((message) => message === "Property 'operand' does not exist on type 'UnaryExpr'")).toBe(false);
  });

});

describe("destructured parameter analysis", () => {
  it("binds every identifier introduced by nested parameter patterns", () => {
    const source = "function unpack({ id, nested :: { value = 1 }, ...meta }, [first, , ...tail]) { return id + value + first; meta; tail }";
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);
    for (const name of ["id", "value", "meta", "first", "tail"]) {
      expect(messages).not.toContain(`Undefined variable '${name}'`);
    }
  });

  it("binds identifiers introduced by brace lambda parameter patterns", () => {
    const source = `const objectLambda = { { amount, points } -> amount + points }
const arrayLambda = { [left, right] -> left + right }`;
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);

    for (const name of ["amount", "points", "left", "right"]) {
      expect(messages).not.toContain(`Undefined variable '${name}'`);
    }
  });
});

describe("named call argument analysis", () => {
  it("accepts named arguments matched to their parameters", () => {
    const source = [
      "fun connect(host: string, port: number) {}",
      'connect(port: 8080, host: "localhost")'
    ].join("\n");
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);
    expect(messages).toEqual([]);
  });

  it("reports a type mismatch on a named argument value", () => {
    const source = [
      "fun connect(host: string, port: number) {}",
      'connect(host: "localhost", port: "nope")'
    ].join("\n");
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);
    expect(messages).toContain("Argument of type 'string' is not assignable to parameter 'port' of type 'number'");
  });

  it("reports an unknown named argument", () => {
    const source = [
      "fun connect(host: string, port: number) {}",
      'connect(host: "localhost", protocol: "https")'
    ].join("\n");
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);
    expect(messages).toContain("No parameter named 'protocol'");
  });

  it("reports a missing required parameter when using named arguments", () => {
    const source = [
      "fun connect(host: string, port: number) {}",
      'connect(host: "localhost")'
    ].join("\n");
    const messages = new Analysis(parseFile(tokenizeReader(source))).getIssues().map((issue) => issue.message);
    expect(messages).toContain("Missing required argument for parameter 'port'");
  });

  describe("JSX expression container type checking", () => {
    it("resolves the type of a variable used inside a JSX attribute expression container", () => {
      const source = dedent`
        fun demo() {
          val greeting: string = "hi"
          return <div class={greeting}></div>
        }
      `;
      const analysis = new Analysis(parseFile(tokenizeReader(source, { jsx: true })));
      // line 3 (0-based: 2), column inside `greeting` inside `{greeting}`
      const hover = analysis.getHoverAt(2, 22);
      expect(hover?.contents).not.toContain("unknown");
      expect(hover?.contents).toContain("string");
    });

    it("reports undefined variable inside a JSX attribute expression container", async () => {
      const source = await readSemanticFixtureSource("reports-undefined-variable-inside-a-jsx-attribute-expression-container");
      const messages = new Analysis(parseFile(tokenizeReader(source, { jsx: true }))).getIssues().map((i) => i.message);
      expect(messages).toContain("Undefined variable 'missing'");
    });

    it("treats an empty JSX attribute expression container as undefined", async () => {
      const source = await readSemanticFixtureSource("treats-an-empty-jsx-attribute-expression-container-as-undefined");
      const messages = new Analysis(parseFile(tokenizeReader(source, { jsx: true }))).getIssues().map((i) => i.message);

      expect(messages).toEqual([]);
    });

    it("reports undefined variable inside a JSX child expression container", async () => {
      const source = await readSemanticFixtureSource("reports-undefined-variable-inside-a-jsx-child-expression-container");
      const messages = new Analysis(parseFile(tokenizeReader(source, { jsx: true }))).getIssues().map((i) => i.message);
      expect(messages).toContain("Undefined variable 'missing'");
    });

    it("reports all component prop diagnostics for destructured parameters", () => {
      const source = dedent`
        fun Page({ name: string, lol: number }) {
          return <h1>{name}</h1>
        }

        const html = <Page name={1} demo="test" name={"test"} />
      `;
      const messages = new Analysis(parseFile(tokenizeReader(source, { jsx: true }))).getIssues().map((i) => i.message);
      expect(messages).toContain("Argument of type 'number' is not assignable to parameter 'name' of type 'string'");
      expect(messages).toContain("No parameter named 'demo'");
      expect(messages).toContain("Missing required argument for parameter 'lol'");
    });

    it("treats JSX children as satisfying the children prop", async () => {
      const source = await readSemanticFixtureSource("treats-jsx-children-as-satisfying-the-children-prop");
      const messages = new Analysis(parseFile(tokenizeReader(source, { jsx: true }))).getIssues().map((i) => i.message);
      expect(messages).not.toContain("Missing required argument for parameter 'children'");
    });

    it("resolves variables visible inside JSX expression containers for autocomplete", () => {
      const source = dedent`
        fun demo() {
          val myVar: string = "x"
          return <div class={myVar}></div>
        }
      `;
      const ast = parseFile(tokenizeReader(source, { jsx: true }));
      const analysis = new Analysis(ast);
      // Position inside the JSX expression container on line 3 (0-based: 2)
      const names = analysis.getVisibleSymbolsAt(2, 22).map((s) => s.name);
      expect(names).toContain("myVar");
    });

    it("accepts JSX props inherited through imported generic interfaces", () => {
      const source = dedent`
        import { InputHTMLAttributes } from "preact"

        interface HTMLInputElement {
        }

        interface InputProperties extends InputHTMLAttributes<HTMLInputElement> {
          mySpecialProp: any
        }

        const Input = (props: InputProperties) => <input {...props} />
        const html = <Input mySpecialProp="" style="" />
      `;
      const externalSource = dedent`
        export interface HTMLAttributes<T> {
          style?: string
        }

        export interface InputHTMLAttributes<T> extends HTMLAttributes<T> {
        }
      `;

      const ast = parseFile(tokenizeReader(source, { jsx: true }));
      const externalDeclarations = parseSource(externalSource, { language: "typescript" }).ast!.body;
      const analysis = new Analysis(ast, { externalDeclarations });
      const messages = analysis.getIssues().map((issue) => issue.message);

      expect(messages).not.toContain("No parameter named 'style'");
    });

    it("treats double-brace JSX callback props as zero-argument lambdas", async () => {
      const source = await readSemanticFixtureSource("treats-double-brace-jsx-callback-props-as-zero-argument-lambdas");
      const analysis = new Analysis(parseFile(tokenizeReader(source, { jsx: true })));
      expect(analysis.getIssues()).toEqual([]);
    });

    it("contextually types equivalent callable members in JSX callback prop unions", async () => {
      const source = await readSemanticFixtureSource("contextually-types-equivalent-callable-members-in-jsx-callback-prop-unions");
      const analysis = new Analysis(parseFile(tokenizeReader(source, { jsx: true })));

      expect(analysis.getIssues()).toEqual([]);
    });
  });
});
