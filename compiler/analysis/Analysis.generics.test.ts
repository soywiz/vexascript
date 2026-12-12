import { readSemanticFixtureSource } from "../test/semanticFixtures";
import { NodeKind } from "compiler/ast/ast";
import { describe, expect, it } from "../test/expect";
import { parseFile } from "compiler/parser/parser";
import { tokenizeReader } from "compiler/parser/tokenizer";
import { Analysis } from "./Analysis";
import type { AnalysisSymbol } from "./Analysis";
import { getTypeRenderMetrics, namedType, resetTypeRenderMetrics } from "./types";
import dedent from "compiler/utils/dedent";
import { parseSource } from "compiler/pipeline/parse";

function symbolsOfVisibleSymbolsAt(source: string, line: number, character: number): Map<string, AnalysisSymbol> {
  const ast = parseFile(tokenizeReader(source));
  const analysis = new Analysis(ast);
  return new Map(analysis.getVisibleSymbolsAt(line, character).map((symbol) => [symbol.name, symbol]));
}

describe("Analysis", () => {
  it("bounds type rendering for an invalid call through overloaded generic declarations", () => {
    const properties = Array.from({ length: 100 }, (_, index) => `p${index}: string`).join(";\n");
    const overloads = Array.from({ length: 12 }, (_, overloadIndex) => {
      const handlers = Array.from(
        { length: overloadIndex + 1 },
        () => "Handler<T, U>"
      ).join(", ");
      return `
        <T extends Huge, U extends Huge = T>(path: string, ...handlers: [${handlers}]): U;
      `;
    }).join("");
    const externalSource = `
      export interface Huge {
        ${properties}
      }
      export type Handler<T, U> = (value: T) => U;
      export interface HandlerInterface {
        ${overloads}
      }
      export interface Router {
        route: HandlerInterface;
      }
    `;
    const source = dedent`
      import { router } from "router"
      fun delay(ms: number) {}
      router.route("/path", value => {
        delay(1000, missing)
        return value
      })
    `;
    const externalDeclarations = parseSource(externalSource, { language: "typescript" }).ast!.body;

    resetTypeRenderMetrics();
    const analysis = new Analysis(parseFile(tokenizeReader(source)), {
      externalDeclarations,
      importedSymbols: new Map([["router", { type: namedType("Router") }]])
    });
    const renderMetrics = getTypeRenderMetrics();

    expect(analysis.getIssues().some((issue) => issue.message.includes("missing"))).toBe(true);
    expect(renderMetrics.work).toBeLessThan(5_000);
  });

  it("reports calling non-callable values instead of silently resolving to unknown", () => {
    const source = dedent`
      fun demo(): bigint {
        val test: int = 10
        test()
        return BigInt(test)
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'int' is not callable");
  });

  it("reports constructing non-constructable values instead of silently resolving to unknown", () => {
    const source = dedent`
      fun demo() {
        val test: int = 1
        new test()
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'int' is not constructable");
  });

  it("supports assignability between compatible function types beyond strict equality", () => {
    const source = dedent`
      fun target(a: number): int {
        return 1
      }
      fun compatible(a: int, b?: int): int {
        return a
      }
      fun incompatible(a: string): int {
        return 1
      }
      fun demo() {
        let callback = target
        callback = compatible
        callback = incompatible
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("compatible") && message.includes("not assignable"))
    ).toBe(false);
    expect(messages).toContain(
      "Type '(a: string) => int' is not assignable to type '(a: number) => int'"
    );
  });

  it("infers object literal shapes and validates named-type members structurally", () => {
    const source = dedent`
      class Pair(val x: int, val y: int)
      fun sum(pair: Pair): int {
        return pair.x + pair.y
      }
      fun demo() {
        let pair: Pair = { x: 1i, y: 2i }
        return sum({ x: 3i, y: 4i })
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("not assignable"))).toBe(false);
    expect(messages.some((message) => message.includes("does not exist on type"))).toBe(false);
  });

  it("contextually preserves literals inside optional aliased unions", async () => {
    const source = await readSemanticFixtureSource("contextually-preserves-literals-inside-optional-aliased-unions");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues()).toEqual([]);
  });

  it("infers object method types and checks method bodies", () => {
    const source = dedent`
      fun demo() {
        let calc = { add(a: int, b: int): int { return a + b } }
        let value: int = calc.add(1, 2)
        let bad: string = calc.add(1, 2)
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'int' is not assignable to type 'string'");
    expect(messages.some((message) => message.includes("Property 'add' does not exist"))).toBe(false);
  });

  it("reports missing members for inferred object literal shapes", () => {
    const source = dedent`
      fun demo() {
        let pair = { x: 1i, y: 2i }
        return pair.z
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Property 'z' does not exist on type '{ x: int, y: int }'");
  });

  it("infers shorthand and spread object literal shapes and checks spread operands", () => {
    const source = dedent`
      fun demo() {
        let a = 1i
        let base = { name: "Ada" }
        let merged = { a, ...base, name: "Grace" }
        let age: int = merged.name
        let invalid = { ...a }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
    expect(messages).toContain("Spread types may only be created from object types; got 'int'");
    expect(messages.some((message) => message.includes("Undefined variable 'a'"))).toBe(false);
  });

  it("allows object spread from any while keeping explicit properties", async () => {
    const source = await readSemanticFixtureSource("allows-object-spread-from-any-while-keeping-explicit-properties");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("propagates array element type through iterator and computed assignment", () => {
    const source = dedent`
      let nums = [1i, 2i, 3i]
      for (value in nums) {
        let s: string = value
      }
      nums[0i] = "x"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'int' is not assignable to type 'string'");
    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("adds nested-expression context for type mismatches", () => {
    const source = dedent`
      let value: int = 1 + "x"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
    expect(
      messages.some((message) => message.startsWith("Nested type mismatch: expression"))
    ).toBe(true);
  });

  it("specializes explicit generic function calls", () => {
    const source = dedent`
      fun identity<T>(value: T): T {
        return value
      }
      let ok: string = identity<string>("hello")
      let wrongReturn: number = identity<string>("hello")
      let wrongArgument = identity<number>("hello")
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'string' is not assignable to type 'number'");
    expect(messages).toContain("Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number'");
    expect(messages.some((message) => message.includes("Unknown type 'T'"))).toBe(false);
  });

  it("treats nullable generic call type arguments as a union with undefined", async () => {
    const source = await readSemanticFixtureSource("treats-nullable-generic-call-type-arguments-as-a-union-with-undefined");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const symbols = new Map(analysis.getVisibleSymbolsAt(6, 5).map((symbol) => [symbol.name, symbol]));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    expect(symbols.get("context")?.valueType).toBe("CounterContextValue?");
  });

  it("infers generic function type arguments from call arguments", () => {
    const source = dedent`
      fun identity<T>(value: T): T {
        return value
      }
      fun first<T>(items: T[]): T {
        return items[0i]
      }
      let okString: string = identity("hello")
      let wrongString: int = identity("hello")
      let okArray: int = first([1i, 2i, 3i])
      let wrongArray: string = first([1i, 2i, 3i])
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter((message) => message === "Type 'string' is not assignable to type 'int'")).toHaveLength(1);
    expect(messages.filter((message) => message === "Type 'int' is not assignable to type 'string'")).toHaveLength(1);
    expect(messages.some((message) => message.includes("Unknown type 'T'"))).toBe(false);
  });

  it("terminates generic inference for recursive object types", async () => {
    const source = await readSemanticFixtureSource("terminates-generic-inference-for-recursive-object-types");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("infers generic function type arguments from contextual return types", () => {
    const source = dedent`
      fun make<T>(): T {
      }
      fun empty<T>(): T[] {
      }
      let text: string = make()
      let numbers: int[] = empty()
      let badExplicit: string = make<number>()
      let badArray: int[] = empty<string>()
      let assigned: string
      assigned = make()
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter((message) => message === "Type 'number' is not assignable to type 'string'")).toHaveLength(1);
    expect(messages.filter((message) => message === "Type 'string[]' is not assignable to type 'int[]'")).toHaveLength(1);
    expect(messages.some((message) => message.includes("Type 'T' is not assignable"))).toBe(false);
  });

  it("allows empty and unknown[] arrays to be assigned to typed arrays", () => {
    const source = dedent`
      fun demo() {
        const a: int[] = []
        const b: string[] = []
        let c: int[]
        c = []
        const u: unknown[] = []
        const d: int[] = u
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter((message) => message.includes("is not assignable to type"))).toHaveLength(0);
  });

  it("contextually types empty arrays in generic class fields", async () => {
    const source = await readSemanticFixtureSource("contextually-types-empty-arrays-in-generic-class-fields");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("accepts structurally compatible optional values for optional parameters", () => {
    const source = dedent`
      interface XY {
        x: number
        y: number
      }
      declare fun setBox(center?: XY, angle?: number): void
      let center: { x: number, y: number } | undefined
      let angle: number | undefined
      setBox(center, angle)
    `;

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("preserves string literals when inferring constrained type parameters", async () => {
    const source = await readSemanticFixtureSource("preserves-string-literals-when-inferring-constrained-type-parameters");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("infers a class instance through an abstract constructor parameter", async () => {
    const source = await readSemanticFixtureSource("infers-a-class-instance-through-an-abstract-constructor-parameter");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("exposes Object constructor metadata on class instances and values", async () => {
    const source = await readSemanticFixtureSource("exposes-object-constructor-metadata-on-class-instances-and-values");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("uses declared member types for assignments after read narrowing", async () => {
    const source = await readSemanticFixtureSource("uses-declared-member-types-for-assignments-after-read-narrowing");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("uses array and object literal context for nested generic call return inference", () => {
    const source = dedent`
      interface Box {
        value: string
      }
      fun make<T>(): T {
      }
      let values: string[] = [make()]
      let boxed: Box = { value: make() }
      let badValues: int[] = [make<string>()]
      let badBox: Box = { value: make<number>() }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter((message) => message === "Type 'string[]' is not assignable to type 'int[]'")).toHaveLength(1);
    expect(messages.filter((message) => message === "Type '{ value: number }' is not assignable to type 'Box'")).toHaveLength(1);
    expect(messages.some((message) => message.includes("Type 'T' is not assignable"))).toBe(false);
  });

  it("contextually types function arguments before generic call inference", () => {
    const source = dedent`
      interface Mapper<T, U> {
        map(item: T): U
      }
      fun mapValue<T, U>(value: T, mapper: Mapper<T, U>): U {
      }
      let okNumber: number = mapValue(1i, { map: item => 1i })
      let okText: string = mapValue("hello", { map: item => "ok" })
      let wrongArgument = mapValue(1i, { map: item => item.missing })
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);
    const symbols = symbolsOfVisibleSymbolsAt(source, 4, 3);

    expect(symbols.get("okNumber")?.valueType).toBe("number");
    expect(symbols.get("okText")?.valueType).toBe("string");
    expect(messages).toContain(
      "Argument 2 of type '{ map: (item: int) => unknown }' is not assignable to parameter 'mapper' of type 'Mapper<int, U>'"
    );
    expect(messages.some((message) => message.includes("Undefined variable 'item'"))).toBe(false);
    expect(messages.some((message) => message.includes("Type 'T' is not assignable"))).toBe(false);
  });

  it("keeps explicit generic function type arguments authoritative over inference", () => {
    const source = dedent`
      fun identity<T>(value: T): T {
        return value
      }
      let wrongArgument = identity<number>("hello")
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Argument 1 of type 'string' is not assignable to parameter 'value' of type 'number'");
  });

  it("rejects explicit type arguments on non-generic calls and when too many are supplied", () => {
    const source = dedent`
      fun App() {
      }
      fun useState<S>(initialState: S): S {
        return initialState
      }
      fun useRef<T>() {
      }
      App<int>()
      useState<number, int>(0)
      useRef<string, number, number>()
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Expected at most 0 type argument(s), but got 1");
    expect(messages).toContain("Expected at most 1 type argument(s), but got 2");
    expect(messages).toContain("Expected at most 1 type argument(s), but got 3");
  });

  it("resolves generic type aliases in annotations and member access", () => {
    const source = dedent`
      class Box<T> {
        value: T
      }
      type Text = string
      type TextBox = Box<Text>
      type Boxed<T> = Box<T>
      let ok: Text = "hello"
      let bad: Text = 1i
      let box: Boxed<Text> = new Box<string>()
      let value: string = box.value
      let wrongValue: int = box.value
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter((message) => message === "Type 'int' is not assignable to type 'string'")).toHaveLength(1);
    expect(messages.filter((message) => message === "Type 'string' is not assignable to type 'int'")).toHaveLength(1);
    expect(messages.some((message) => message.includes("Unknown type 'Text'"))).toBe(false);
    expect(messages.some((message) => message.includes("Unknown type 'Boxed'"))).toBe(false);
  });

  it("accepts mapped and conditional aliases conservatively", async () => {
    const source = await readSemanticFixtureSource("accepts-mapped-and-conditional-aliases-conservatively");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("expands mapped aliases whose property values use conditional branches", async () => {
    const source = await readSemanticFixtureSource("expands-mapped-aliases-whose-property-values-use-conditional-branches");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("resolves common TypeScript utility aliases beyond Partial and Pick", () => {
    const source = dedent`
      type WithoutNulls = NonNullable<string | null | undefined>
      type LoadingState = Exclude<"idle" | "loading" | "done", "idle">
      type FinalState = Extract<"idle" | "loading" | "done", "done" | "error">
      type Labels = Record<"title" | "subtitle", string>
      type Config = Readonly<{ theme: string, retries: int }>
      type Settled = Awaited<Promise<Promise<string>>>
      type Fn = (name: string, count: int) => boolean
      type FnReturn = ReturnType<Fn>
      type FnParameters = Parameters<Fn>

      let withoutNulls: WithoutNulls = "Ada"
      let loading: LoadingState = "loading"
      let final: FinalState = "done"
      let labels: Labels = { title: "Hello", subtitle: "World" }
      let config: Config = { theme: "light", retries: 3i }
      let settled: Settled = "ok"
      let fnReturn: FnReturn = true
      let fnParameters: FnParameters = ["Ada", 1i]
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves constructor and this-parameter utility aliases", () => {
    const source = dedent`
      class User {
        constructor(name: string, age: int) {}
      }

      type UserCtorArgs = ConstructorParameters<User>
      type UserInstance = InstanceType<User>
      type Method = (this: User, value: string) => boolean
      type Receiver = ThisParameterType<Method>
      type BoundMethod = OmitThisParameter<Method>

      let ctorArgs: UserCtorArgs = ["Ada", 1i]
      let user: UserInstance = new User("Ada", 1i)
      let receiver: Receiver = user
      let bound: BoundMethod = (value: string) => true
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves identity and string-transform utility aliases", () => {
    const source = dedent`
      type Literal = "hello world"
      type Alias = NoInfer<Literal>
      type Context = ThisType<{ name: string }>
      type Loud = Uppercase<Literal>
      type Quiet = Lowercase<"HELLO WORLD">
      type Title = Capitalize<"hello">
      type Camel = Uncapitalize<"Hello">

      let alias: Alias = "hello world"
      let context: Context = { name: "Ada" }
      let loud: Loud = "HELLO WORLD"
      let quiet: Quiet = "hello world"
      let title: Title = "Hello"
      let camel: Camel = "hello"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves template literal types from literal unions and wide strings conservatively", () => {
    const source = dedent`
      type Prefix = "pre"
      type Event = "click" | "focus"
      type EventName = \`\${Prefix}:\${Event}\`
      type DynamicEventName = \`\${string}:\${Event}\`

      let click: EventName = "pre:click"
      let focus: EventName = "pre:focus"
      let dynamic: DynamicEventName = "anything:click"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves readonly array and tuple shorthand types", () => {
    const source = dedent`
      type ReadonlyNames = readonly string[]
      type ReadonlyPair = readonly [name: string, count: int]
      type First<T extends ReadonlyArray<unknown>> = T[number]

      let names: ReadonlyNames = ["Ada", "Grace"]
      let pair: ReadonlyPair = ["Ada", 1i]
      let arrayLike: ReadonlyArray<string> = names
      let firstName: First<ReadonlyNames> = "Ada"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("treats readonly arrays and tuples as non-mutable targets", () => {
    const source = dedent`
      type ReadonlyNames = readonly string[]
      type ReadonlyPair = readonly [name: string, count: int]

      let mutableNames: string[] = ["Ada"]
      let readonlyNames: ReadonlyNames = mutableNames
      let mutableFromReadonly: string[] = readonlyNames

      let readonlyPair: ReadonlyPair = ["Ada", 1i]
      readonlyNames[0i] = "Grace"
      readonlyPair[1i]++
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([
      "Type 'readonly string[]' is not assignable to type 'string[]'",
      "Cannot assign through readonly index access",
      "Cannot assign through readonly index access"
    ]);
  });

  it("treats Readonly and mapped readonly object properties as non-mutable targets", () => {
    const source = dedent`
      type User = { id: int, name?: string }
      type FrozenUser = Readonly<User>
      type Freeze<T> = { readonly [K in keyof T]: T[K] }
      type FrozenViaMapped = Freeze<User>
      type MutableAgain = { -readonly [K in keyof FrozenViaMapped]-?: FrozenViaMapped[K] }

      let frozenUser: FrozenUser = { id: 1i, name: "Ada" }
      let frozenViaMapped: FrozenViaMapped = { id: 2i }
      let mutableAgain: MutableAgain = { id: 3i, name: "Grace" }
      let exactUser: { id: int, name: string } = mutableAgain

      frozenUser.id = 2i
      frozenViaMapped["id"] = 4i
      mutableAgain.id = 5i
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([
      "Cannot assign to readonly member 'id'",
      "Cannot assign to readonly member 'id'"
    ]);
  });

  it("resolves top-level conditional aliases that use common infer patterns", () => {
    const source = dedent`
      type Element<T> = T extends (infer U)[] ? U : T
      type AwaitedValue<T> = T extends Promise<infer U> ? U : T
      type Result<T> = T extends (...args: any) => infer R ? R : never

      type Handler = (name: string, count: int) => boolean

      let element: Element<string[]> = "Ada"
      let awaitedValue: AwaitedValue<Promise<int>> = 1i
      let result: Result<Handler> = true
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves constrained infer, nested conditional branches, and distributive conditional aliases", () => {
    const source = dedent`
      type Constrained<T> = T extends infer U extends string ? U : never
      type Recursive<T> = T extends string ? true : T extends number ? false : never
      type Dist<T> = T extends string ? "text" : "other"

      let constrained: Constrained<"Ada"> = "Ada"
      let recursiveString: Recursive<string> = true
      let recursiveNumber: Recursive<int> = false
      let distributiveText: Dist<string | int> = "text"
      let distributiveOther: Dist<string | int> = "other"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves mapped aliases that remap, filter, and concretize keys", () => {
    const source = dedent`
      interface Person {
        name: string
        age: int
      }
      interface MaybePerson {
        name?: string
      }
      type Labels<T> = { [K in keyof T as \`label_\${K}\`]: T[K] }
      type WithoutName<T> = { [K in keyof T as Exclude<K, "name">]: T[K] }
      type Concrete<T> = { [K in keyof T as K]-?: T[K] }

      let labels: Labels<Person> = { label_name: "Ada", label_age: 1i }
      let labelName: string = labels.label_name
      let onlyAge: WithoutName<Person> = { age: 1i }
      let age: int = onlyAge.age
      let concrete: Concrete<MaybePerson> = { name: "Ada" }
      let concreteName: string = concrete.name
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves unique symbol, assertion signatures, and abstract constructor signatures", () => {
    const source = dedent`
      class User {
        constructor(name: string, age: int) {}
      }
      type Token = unique symbol
      type AssertString = (value: unknown) => asserts value is string
      type UserCtorArgs = ConstructorParameters<abstract new (name: string, age: int) => User>
      type UserInstance = InstanceType<abstract new (name: string, age: int) => User>

      let token: Token = Symbol.iterator
      let assertString: AssertString = (value: unknown) => {}
      let args: UserCtorArgs = ["Ada", 1i]
      let user: UserInstance = new User("Ada", 1i)
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows identifiers after local assertion-signature calls", () => {
    const source = dedent`
      fun assertString(value: unknown): asserts value is string {}

      let maybe: unknown = "Ada"
      assertString(maybe)
      let ok: string = maybe
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows stable member expressions after local assertion-signature calls", () => {
    const source = dedent`
      fun assertPresent(value: string?): asserts value {}

      let box: { item: string? } = { item: "Ada" }
      assertPresent(box.item)
      let ok: string = box.item
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows nullable values after local generic bare assertion-signature calls", () => {
    const source = dedent`
      fun assertPresent<T>(value: T): asserts value {}

      let maybeHeadline: string? = "Ready"
      assertPresent(maybeHeadline)
      let okHeadline: string = maybeHeadline
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("supports generic type annotations in classes and interfaces", async () => {
    const source = await readSemanticFixtureSource("supports-generic-type-annotations-in-classes-and-interfaces");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("accepts class extends/implements with generic type arguments", async () => {
    const source = await readSemanticFixtureSource("accepts-class-extends-implements-with-generic-type-arguments");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("does not treat generic type arguments in 'new' expressions as runtime identifiers", () => {
    const source = dedent`
      class Map<K, V> {
        a: K
        b: V
      }
      fun demo() {
        const map: boolean = new Map<string, string>()
        map
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Undefined variable 'string'"))).toBe(false);
    expect(messages).toContain("Type 'Map<string, string>' is not assignable to type 'boolean'");
  });

  it("infers no-argument constructor type parameters from the declared target type", () => {
    const source = dedent`
      class Box<T> {
        value: T
      }
      fun demo() {
        const box: Box<string> = new Box()
        const value: string = box.value
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("treats class accessors as typed properties and validates accessor parameters", () => {
    const source = dedent`
      class Box {
        get value(): string {
          return "ok"
        }
        set value(next: string) {
        }
        get bad(value: string): string {
          return value
        }
        set missing() {
        }
      }
      let box: Box
      const ok: string = box.value
      const fail: int = box.value
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
    expect(messages).toContain("Getter 'bad' cannot declare parameters");
    expect(messages).toContain("Setter 'missing' must declare exactly one parameter");
    expect(messages.some((message) => message.includes("Property 'value' does not exist"))).toBe(false);
  });

  it("keeps implicit getter-setter references typed as properties inside class methods", async () => {
    const source = await readSemanticFixtureSource("keeps-implicit-getter-setter-references-typed-as-properties-inside-class-methods");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("treats getter shorthand members as typed properties", () => {
    const source = dedent`
      class Rect {
        width: number
        height: number
        area: number => this.width * this.height
      }
      let rect: Rect
      const ok: number = rect.area
      const fail: string = rect.area
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'number' is not assignable to type 'string'");
    expect(messages.some((message) => message.includes("Property 'area' does not exist"))).toBe(false);
  });

  it("resolves class member types from generic specifics", () => {
    const source = dedent`
      class Map<K, V> {
        a: K
        b: V
      }
      fun demo() {
        const map: Map<string, int> = new Map<string, int>()
        const ok: string = map.a
        const fail: int = map.a
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Property 'a' does not exist"))).toBe(false);
    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("resolves generic class method signatures from specifics", () => {
    const source = dedent`
      class Map<K, V> {
        get(key: K): V {
        }
      }
      fun demo() {
        const map: Map<string, int> = new Map<string, int>()
        const ok: int = map.get("id")
        const badArg: int = map.get(1i)
        const badReturn: string = map.get("id")
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("Argument 1 of type 'int' is not assignable to parameter 'key' of type 'string'"))
    ).toBe(true);
    expect(messages).toContain("Type 'int' is not assignable to type 'string'");
  });

  it("resolves inherited members from generic extends specifics", () => {
    const source = dedent`
      class Base<T> {
        value: T
      }
      class Child extends Base<string> {
      }
      fun demo() {
        const child = new Child()
        const ok: string = child.value
        const bad: int = child.value
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Property 'value' does not exist"))).toBe(false);
    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("resolves members from generic interfaces through extends and implements", () => {
    const source = dedent`
      interface Readable<T> {
        read(): T
      }
      interface NamedReadable<T> extends Readable<T> {
      }
      class Reader implements NamedReadable<string> {
        read(): string {
        }
      }
      fun demo() {
        const reader = new Reader()
        const ok: string = reader.read()
        const bad: int = reader.read()
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Property 'read' does not exist"))).toBe(false);
    expect(messages).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("validates constrained generic type arguments on declarations and calls", () => {
    const source = dedent`
      interface Entity {
        id: string
      }
      class User implements Entity {
        id: string
      }
      class Box<T extends Entity> {
        value: T
      }
      fun readId<T extends Entity>(value: T): string {
      }
      fun demo() {
        const okBox: Box<User> = new Box<User>()
        const badBox: Box<string> = new Box<string>()
        const ok = readId(new User())
        const bad = readId("nope")
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Type argument 'string' does not satisfy constraint 'Entity' for type parameter 'T'"
    );
    expect(messages.some((message) => message.includes("Type argument 'User' does not satisfy"))).toBe(false);
  });

  it("accepts tuple type arguments that satisfy collapsed rest constraints", () => {
    const source = dedent`
      type NonEmptyStrings<T extends readonly [string, ...string[]]> = T
      type Pair = NonEmptyStrings<[string, string]>
      type Element<T extends readonly [string, ...string[]]> = T[number]
      const value: Element<Pair> = "ok"
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
    expect(symbolsOfVisibleSymbolsAt(source, 3, 6).get("value")?.valueType).toBe("string");
  });

  it("validates inferred generic class constraints for constructor calls", () => {
    const source = dedent`
      class Entity(val id: int)
      class Box<T extends Entity>(val value: T)
      val valid = Box(Entity(1))
      val invalid = Box("nope")
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Type argument 'string' does not satisfy constraint 'Entity' for type parameter 'T'"
    );
    expect(messages.some((message) => message.includes("Type argument 'Entity' does not satisfy"))).toBe(false);
  });

  it("accepts DataView constructor constraints for ArrayBuffer values", async () => {
    const source = await readSemanticFixtureSource("accepts-dataview-constructor-constraints-for-arraybuffer-values");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("does not satisfy constraint"))).toBe(false);
  });

  it("reports missing properties when class does not satisfy implemented interface", () => {
    const source = dedent`
      interface Readable {
        value: string
      }
      class Reader implements Readable {
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Class 'Reader' incorrectly implements interface 'Readable'. Property 'value' is missing"
    );
  });

  it("reports incompatible property types in implemented interface contracts", () => {
    const source = dedent`
      interface Store {
        save(value: string): string
      }
      class NumberStore implements Store {
        save(value: int): int {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Class 'NumberStore' incorrectly implements interface 'Store'. Property 'save' is of type '(value: int) => int' but expected '(value: string) => string'"
    );
  });

  it("reports optionality mismatch in implemented interface method parameters", () => {
    const source = dedent`
      interface Runner {
        run(step: int): int
      }
      class BadRunner implements Runner {
        run(step?: int): int {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Class 'BadRunner' incorrectly implements interface 'Runner'. Property 'run' is of type '(step?: int) => int' but expected '(step: int) => int'"
    );
  });

  it("assumes void return type for interface methods without explicit return annotation", () => {
    const source = dedent`
      interface Runner {
        run(step: int)
      }
      class BadRunner implements Runner {
        run(step: int): int {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Class 'BadRunner' incorrectly implements interface 'Runner'. Property 'run' is of type '(step: int) => int' but expected '(step: int) => void'"
    );
  });

  it("accepts class methods without explicit return type when interface method implies void", () => {
    const source = dedent`
      interface Runner {
        run(step: int)
      }
      class GoodRunner implements Runner {
        run(step: int) {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("incorrectly implements interface"))
    ).toBe(false);
  });

  it("accepts getter shorthand members for implemented interface properties", () => {
    const source = dedent`
      interface Shape {
        area: number
      }
      class Rectangle implements Shape {
        width: number
        height: number
        area: number => this.width * this.height
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("incorrectly implements interface"))
    ).toBe(false);
  });

  it("validates colon interface contracts against own class members", () => {
    const source = dedent`
      interface Shape {
        area: number
        perimeter: number
        describe(): string
      }
      class Rectangle : Shape {
        width: number
        height: number
        area() => this.width * this.height
        perimeter() => 2 * (this.width + this.height)
        describe() => \`Rectangle(\${this.width}x\${this.height})\`
      }
      class Circle : Shape {
        radius: number
        area => Math.PI * radius * radius
        perimeter => 2 * Math.PI * radius
        describe() => \`Circle(r=\${this.radius})\`
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain(
      "Class 'Rectangle' incorrectly implements interface 'Shape'. Property 'area' is of type '() => number' but expected 'number'"
    );
    expect(messages).toContain(
      "Class 'Rectangle' incorrectly implements interface 'Shape'. Property 'perimeter' is of type '() => number' but expected 'number'"
    );
    expect(
      messages.some((message) => message.includes("Class 'Circle' incorrectly implements interface 'Shape'"))
    ).toBe(false);
  });

  it("accepts delegated class interfaces as implemented members", async () => {
    const source = await readSemanticFixtureSource("accepts-delegated-class-interfaces-as-implemented-members");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("accepts shorthand class methods with explicit return types when implementing interfaces", async () => {
    const source = await readSemanticFixtureSource("accepts-shorthand-class-methods-with-explicit-return-types-when-implementing-interfaces");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("accepts shorthand class methods with inferred return types when implementing interfaces", () => {
    const source = dedent`
      interface Shape {
        describe(): string
      }
      class Rectangle implements Shape {
        width: number
        height: number
        describe() => \`Rectangle(\${this.width}x\${this.height})\`
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(
      messages.some((message) => message.includes("incorrectly implements interface"))
    ).toBe(false);
  });

  it("resolves lambda parameters inside lambda scope", () => {
    const source = dedent`
      declare function apply(fn): int
      let x = apply((a, b, c) => a + b + c)
      let y = apply(function(a: int, b: int, c: int) { return a + b + c })
      let z = apply(callable { a, b, c -> a + b + c })
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message === "Undefined variable 'a'")).toBe(false);
    expect(messages.some((message) => message === "Undefined variable 'b'")).toBe(false);
    expect(messages.some((message) => message === "Undefined variable 'c'")).toBe(false);
  });

  it("loads ECMAScript runtime declarations as ambient globals", async () => {
    const source = await readSemanticFixtureSource("loads-ecmascript-runtime-declarations-as-ambient-globals");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("resolves static constructor members on ambient runtime globals", async () => {
    const source = await readSemanticFixtureSource("resolves-static-constructor-members-on-ambient-runtime-globals");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("resolves merged structural constructors inside ambient namespaces", () => {
    const source = dedent`
      fun demo() {
        let collator = new Intl.Collator("en", { numeric: true })
        let comparison: number = collator.compare("file2", "file10")
        let locales: string[] = Intl.Collator.supportedLocalesOf(["en-US"])
        let localeArgument: Intl.LocalesArgument = "en"
        let numberFormat = new Intl.NumberFormat("en", { style: "currency", currency: "USD" })
        let currencyStyle: Intl.NumberFormatOptionsStyle = numberFormat.resolvedOptions().style
        console.log(comparison, locales.join(","), collator.resolvedOptions().numeric, localeArgument, currencyStyle)
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("reports instance members accessed through a class while accepting static members", () => {
    const source = dedent`
      declare class Box3 {
        min: number
        clone(): Box3
        static create(): Box3
      }
      Box3.create()
      Box3.min
      Box3.clone()
      const box = new Box3()
      box.clone()
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([
      "Member 'min' is not static and cannot be accessed on class 'Box3'",
      "Member 'clone' is not static and cannot be accessed on class 'Box3'"
    ]);
  });

  it("does not let a later interface merge clobber a declare var value type", async () => {
    const source = await readSemanticFixtureSource("does-not-let-a-later-interface-merge-clobber-a-declare-var-value-type");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("uses declared Array<T> members for T[] alias member resolution", async () => {
    const source = await readSemanticFixtureSource("uses-declared-array-t-members-for-t-alias-member-resolution");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Property 'map' does not exist"))).toBe(false);
    expect(messages.some((message) => message === "Undefined variable 'it'")).toBe(false);
  });

  it("does not require return paths for methods declared inside ambient classes", async () => {
    const source = await readSemanticFixtureSource("does-not-require-return-paths-for-methods-declared-inside-ambient-classes");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).not.toContain("Not all code paths return a value");
    expect(messages).toEqual([]);
  });



  it("uses TypeScript as assertions as semantic target types", async () => {
    const source = await readSemanticFixtureSource("uses-typescript-as-assertions-as-semantic-target-types");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Cannot assign value of type 'unknown' to 'string'"))).toBe(false);
    expect(messages).toContain("Type assertion from 'boolean' to 'string' may be unsafe because neither type is assignable to the other");
  });

  it("narrows nullable unions with TypeScript non-null assertions", () => {
    const source = dedent`
      let maybeName: string | null | undefined = "Ada"
      let name: string = maybeName!
      let stillMaybe: string = maybeName
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type 'string | null | undefined' is not assignable to type 'string'");
    expect(messages.filter((message) => message.includes("is not assignable to type"))).toEqual([
      "Type 'string | null | undefined' is not assignable to type 'string'"
    ]);
  });

  it("treats const assertions as erased assertions that keep the expression type", async () => {
    const source = await readSemanticFixtureSource("treats-const-assertions-as-erased-assertions-that-keep-the-expression-type");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("binds super in derived class methods for inherited member semantics", () => {
    const source = dedent`
      class Base {
        label(): string { return "base" }
      }
      class Child extends Base {
        label(): string {
          return super.label()
        }
        mismatch(): number {
          let value: number = super.label()
          return value
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).not.toContain("Undefined variable 'super'");
    expect(messages).toContain("Type 'string' is not assignable to type 'number'");
  });

  it("validates private and protected class member access", () => {
    const source = dedent`
      class Base {
        private secret: string
        protected token: string
        read() {
          return this.secret
        }
      }
      class Child extends Base {
        readToken() {
          return this.token
        }
      }
      let base: Base
      let child: Child
      base.secret
      base.token
      child.token
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Member 'secret' is private and can only be accessed within class 'Base'");
    expect(messages).toContain("Member 'token' is protected and can only be accessed within class 'Base' or its subclasses");
    expect(messages.filter((message) => message.includes("Member 'token' is protected"))).toHaveLength(2);
  });

  it("analyzes constructor parameter properties as typed readonly members", () => {
    const source = dedent`
      
      class User {
        constructor(public readonly id: string, private age: int) {}
        birthday() {
          this.age = this.age + 1
          this.id = "changed"
        }
      }
      let user = new User("a", 1)
      let id: string = user.id
      let hidden = user.age
      let bad: int = user.id
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Cannot assign to readonly member 'id'");
    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Member 'age' is private and can only be accessed within class 'User'");
    expect(analysis.getIssues().map((issue) => issue.message)).toContain("Type 'string' is not assignable to type 'int'");
  });

  it("enforces access and readonly modifiers on primary constructor properties", () => {
    const source = dedent`
      class Base(private val secret: int, protected var token: int, public readonly var id: int) {
        changeId() {
          this.id = 2i
        }
      }
      class Child(const secret: int, const token: int, const id: int) extends Base(secret, token, id) {
        readToken() => this.token
      }
      let base = Base(1i, 2i, 3i)
      let hidden = base.secret
      let guarded = base.token
      base.id = 4i
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Member 'secret' is private and can only be accessed within class 'Base'");
    expect(messages).toContain("Member 'token' is protected and can only be accessed within class 'Base' or its subclasses");
    expect(messages.filter((message) => message === "Cannot assign to readonly member 'id'")).toHaveLength(2);
  });

  it("validates readonly and abstract class member semantics", () => {
    const source = dedent`
      abstract class Base {
        public readonly id: string
        abstract run(): void
        constructor() {
          this.id = "init"
        }
        rename() {
          this.id = "next"
        }
      }
      class Bad {
        abstract missing(): void
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Cannot assign to readonly member 'id'");
    expect(messages).toContain("Abstract member 'missing' can only appear within an abstract class");
    expect(messages).not.toContain("Class method 'run' must have a body");
  });

  it("validates primary-constructor arguments forwarded to a base class", () => {
    const source = dedent`
      class Base(val value: int)
      class Valid(value: int) : Base(value)
      class Invalid(value: string) : Base(value)
    `;

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([
      "Argument 1 of type 'string' is not assignable to parameter 'value' of type 'int'"
    ]);
  });

  it("requires primary constructors to invoke a base constructor with required arguments", () => {
    const source = dedent`
      class RequiredBase(val value: int)
      class MissingEmpty() extends RequiredBase
      class MissingNamed(value: int) extends RequiredBase
      class Valid(value: int) extends RequiredBase(value)

      class OptionalBase(val value: int = 1i)
      class OptionalChild() extends OptionalBase
    `;

    const analysis = new Analysis(parseFile(tokenizeReader(source)));
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.filter(
      (message) => message === "Expected at least 1 argument(s), but got 0"
    )).toHaveLength(2);
  });

  it("requires arguments for an imported base primary constructor", () => {
    const externalDeclarations = parseFile(tokenizeReader(
      "export class Base(val value: int)"
    )).body;
    const ast = parseFile(tokenizeReader(
      "class Child(value: int) extends Base"
    ));

    const messages = new Analysis(ast, { externalDeclarations })
      .getIssues()
      .map((issue) => issue.message);

    expect(messages).toContain("Expected at least 1 argument(s), but got 0");
  });

  it("rejects direct construction of abstract classes", () => {
    const source = dedent`
      abstract class Demo(val value: int)
      Demo(1i)
      new Demo(2i)
    `;

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([
      "Cannot instantiate abstract class 'Demo'",
      "Cannot instantiate abstract class 'Demo'"
    ]);
  });

  describe("abstract member implementation", () => {
    function issuesFor(source: string) {
      const ast = parseFile(tokenizeReader(source));
      return new Analysis(ast).getIssues();
    }

    it("reports a concrete class that leaves an inherited abstract method unimplemented", () => {
      const issues = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo()
        }
        class Demo extends Test {
        }
      `);
      const missing = issues.find((issue) => issue.code === "ABSTRACT_MEMBER_NOT_IMPLEMENTED");
      expect(missing?.message).toBe(
        "Non-abstract class 'Demo' does not implement inherited abstract member 'demo' from class 'Test'"
      );
    });

    it("does not report when the abstract method is implemented", () => {
      const messages = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo()
        }
        class Demo extends Test {
          fun demo() {
          }
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("does not implement inherited abstract"))).toEqual([]);
    });

    it("does not require an abstract subclass to implement abstract members", () => {
      const messages = issuesFor(dedent`
        abstract class Test {
          abstract fun demo()
        }
        abstract class Middle extends Test {
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("does not implement inherited abstract"))).toEqual([]);
    });

    it("reports an abstract method left unimplemented across multiple levels", () => {
      const messages = issuesFor(dedent`
        abstract class Test {
          abstract fun demo()
        }
        abstract class Middle extends Test {
        }
        class Leaf extends Middle {
        }
      `).map((issue) => issue.message);
      expect(messages).toContain(
        "Non-abstract class 'Leaf' does not implement inherited abstract member 'demo' from class 'Test'"
      );
    });

    it("is satisfied when an intermediate abstract class implements the member", () => {
      const messages = issuesFor(dedent`
        abstract class Test {
          abstract fun demo()
        }
        abstract class Middle extends Test {
          fun demo() {
          }
        }
        class Leaf extends Middle {
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("does not implement inherited abstract"))).toEqual([]);
    });

    it("reports each unimplemented abstract member separately", () => {
      const messages = issuesFor(dedent`
        abstract class Shape {
          abstract fun area(): number
          abstract fun perimeter(): number
        }
        class Square extends Shape {
        }
      `).map((issue) => issue.message);
      expect(messages).toContain(
        "Non-abstract class 'Square' does not implement inherited abstract member 'area' from class 'Shape'"
      );
      expect(messages).toContain(
        "Non-abstract class 'Square' does not implement inherited abstract member 'perimeter' from class 'Shape'"
      );
    });

    it("reports an abstract member implemented with the wrong signature and no 'override'", () => {
      const issue = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        class Demo extends Test {
          demo(): void {
          }
        }
      `).find((candidate) => candidate.code === "ABSTRACT_MEMBER_SIGNATURE_MISMATCH");
      expect(issue?.message).toBe(
        "Class 'Demo' does not correctly implement abstract member 'demo' from class 'Test'. Expected signature '(a: int) => void'"
      );
      expect((issue?.data as { expectedType?: string } | undefined)?.expectedType).toBe("(a: int) => void");
    });

    it("does not double-report a wrong-signature implementation declared with 'override'", () => {
      const issues = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        class Demo extends Test {
          override fun demo(): void {
          }
        }
      `);
      expect(issues.filter((issue) => issue.code === "ABSTRACT_MEMBER_SIGNATURE_MISMATCH")).toEqual([]);
      expect(issues.filter((issue) => issue.code === "OVERRIDE_INCOMPATIBLE_MEMBER")).toHaveLength(1);
    });

    it("accepts an abstract member implemented with the correct signature and no 'override'", () => {
      const messages = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        class Demo extends Test {
          demo(a: int): void {
          }
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("does not correctly implement"))).toEqual([]);
    });
  });

  it("validates override usage and compatibility against base members", () => {
    const source = dedent`
      class Base {
        value: string
        read(v: int): string {
        }
      }
      class Child extends Base {
        override value: string
        override read(v: int): string {
        }
      }
      class NoBase {
        override name: string
      }
      class Wrong extends Base {
        override missing: int
        override read(v: string): string {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages.some((message) => message.includes("Child"))).toBe(false);
    expect(messages).toContain(
      "Member 'name' cannot use 'override' because class 'NoBase' does not extend another class"
    );
    expect(messages).toContain(
      "Member 'missing' cannot override because no member with that name exists in base type 'Base'"
    );
    expect(messages).toContain(
      "Member 'read' override type '(v: string) => string' does not match base type '(v: int) => string'"
    );
  });

  describe("override against base classes and interfaces", () => {
    function issuesFor(source: string) {
      const ast = parseFile(tokenizeReader(source));
      return new Analysis(ast).getIssues();
    }

    it("allows 'override' for members declared in an implemented interface", () => {
      const messages = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        interface Sample {
          fun lol2()
        }
        class Demo extends Test implements Sample {
          override fun demo(a: int) {
          }
          override fun lol2(): void {
            throw new Error("Not implemented")
          }
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("cannot override"))).toEqual([]);
      expect(messages.filter((message) => message.includes("cannot use 'override'"))).toEqual([]);
    });

    it("reports an override whose signature does not match the abstract base member", () => {
      const issue = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        class Demo extends Test {
          override fun demo() {
          }
        }
      `).find((candidate) => candidate.code === "OVERRIDE_INCOMPATIBLE_MEMBER");
      expect(issue?.message).toBe(
        "Member 'demo' override type '() => void' does not match base type '(a: int) => void'"
      );
      expect((issue?.data as { expectedType?: string } | undefined)?.expectedType).toBe("(a: int) => void");
    });

    it("still reports 'override' on a class with no supertype at all", () => {
      const messages = issuesFor(dedent`
        class NoBase {
          override name: string
        }
      `).map((issue) => issue.message);
      expect(messages).toContain(
        "Member 'name' cannot use 'override' because class 'NoBase' does not extend another class"
      );
    });

    it("requires 'override' on members that implement a project interface or abstract base", () => {
      const missing = issuesFor(dedent`
        abstract class Test(val ms: number) {
          abstract fun demo(a: int)
        }
        interface Sample {
          fun lol2()
        }
        class Demo extends Test implements Sample {
          fun lol2(): void {
          }
          fun demo(a: int): void {
          }
        }
      `)
        .filter((issue) => issue.code === "MISSING_OVERRIDE_MODIFIER")
        .map((issue) => issue.message);
      expect(missing).toContain(
        "Member 'lol2' must be declared with 'override' because it overrides a member from a base class or interface"
      );
      expect(missing).toContain(
        "Member 'demo' must be declared with 'override' because it overrides a member from a base class or interface"
      );
    });

    it("accepts members that already declare 'override'", () => {
      const messages = issuesFor(dedent`
        interface Sample {
          fun lol2()
        }
        class Demo implements Sample {
          override fun lol2(): void {
          }
        }
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("must be declared with 'override'"))).toEqual([]);
    });

    it("reports imported base members that are missing 'override' as warnings", () => {
      const externalDeclarations = parseFile(tokenizeReader(dedent`
        class Base {
          run(): void {
          }
        }
      `)).body;
      const ast = parseFile(tokenizeReader(dedent`
        class Demo extends Base {
          run(): void {
          }
        }
      `));
      const issue = new Analysis(ast, { externalDeclarations }).getIssues().find(
        (candidate) => candidate.code === "MISSING_OVERRIDE_MODIFIER"
      );
      expect(issue?.message).toBe(
        "Member 'run' must be declared with 'override' because it overrides a member from a base class or interface"
      );
      expect(issue?.severity).toBe("warning");
    });

    it("reports surplus extends and implements clauses", () => {
      const messages = issuesFor(dedent`
        class A {}
        class B {}
        interface I {}
        interface J {}
        class Bad extends A extends B implements I implements J {}
      `).map((issue) => issue.message);
      expect(messages).toContain("A class can only extend a single class");
      expect(messages).toContain(
        "A class can only have one 'implements' clause; list multiple interfaces separated by commas"
      );
    });

    it("accepts a single extends and a single comma-separated implements clause", () => {
      const messages = issuesFor(dedent`
        class A {}
        interface I {}
        interface J {}
        class Good extends A implements I, J {}
      `).map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("can only"))).toEqual([]);
    });

    it("does not require 'override' in TypeScript-mode sources", () => {
      const ast = parseFile(tokenizeReader(dedent`
        interface Chainable {
          next(): this
        }
        class Builder implements Chainable {
          next(): this {
            return this
          }
        }
      `), { language: "typescript" });
      const messages = new Analysis(ast, { language: "typescript" }).getIssues().map((issue) => issue.message);
      expect(messages.filter((message) => message.includes("must be declared with 'override'"))).toEqual([]);
    });
  });

  it("reports class method signatures without body as semantic errors", () => {
    const source = dedent`
      class Demo {
        say(): number
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Class method 'say' must have a body");
    expect(messages.some((message) => message.includes("Expected '{' to start class method body"))).toBe(false);
  });

  it("attaches missing implements contract errors to class name node", () => {
    const source = dedent`
      interface Readable {
        say(): number
      }
      class Map implements Readable {
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const issue = analysis
      .getIssues()
      .find((candidate) => candidate.message.includes("Property 'say' is missing"));

    expect(issue).toBeDefined();
    expect(issue?.node.kind).toBe(NodeKind.Identifier);
    expect((issue?.node as { kind: NodeKind; name?: string }).name).toBe("Map");
  });

  it("attaches incompatible implements contract errors to member name node", () => {
    const source = dedent`
      interface Readable {
        say(): number
      }
      class Map implements Readable {
        say(): string {
        }
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const issue = analysis
      .getIssues()
      .find((candidate) => candidate.message.includes("incorrectly implements interface"));

    expect(issue).toBeDefined();
    expect(issue?.node.kind).toBe(NodeKind.Identifier);
    expect((issue?.node as { kind: NodeKind; name?: string }).name).toBe("say");
  });
  it("checks rest parameters, spread arguments, and optional access types", () => {
    const source = dedent`
      fun collect(label: string, ...values: int[]): int {
        return values[0i]
      }
      let numbers: int[] = [1i, 2i, 3i]
      let moreNumbers = [0i, ...numbers]
      let ok: int = collect("ok", 1i, 2i, ...numbers)
      let bad = collect("bad", "wrong")
      interface MaybeRunner {
        run(): int
      }
      let maybe: MaybeRunner | undefined
      let optionalCall = maybe?.run()
      let optionalElement = numbers?.[0i]
      let badOptional: int = optionalCall
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);
    const symbols = symbolsOfVisibleSymbolsAt(source, 12, 3);

    expect(symbols.get("moreNumbers")?.valueType).toBe("int[]");
    expect(symbols.get("optionalCall")?.valueType).toBe("int?");
    expect(symbols.get("optionalElement")?.valueType).toBe("int?");
    expect(messages).toContain("Argument 2 of type 'string' is not assignable to parameter 'values' of type 'int'");
    expect(messages).toContain("Type 'int?' is not assignable to type 'int'");
  });

  it("infers heterogeneous variadic tuples and accepts value-returning void callbacks", async () => {
    const source = await readSemanticFixtureSource("infers-heterogeneous-variadic-tuples-and-accepts-value-returning-void-callbacks");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("reports member access on nullable receivers unless ?. or ! is used", () => {
    const source = dedent`
      interface MaybeRunner {
        run(): MaybeRunner
      }
      let maybe: MaybeRunner | undefined
      let bad = maybe.run().run()
      let ok1 = maybe?.run()
      let ok2 = maybe!.run()
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'");
    expect(messages.filter((message) => message.includes("Object is possibly 'null' or 'undefined'"))).toHaveLength(1);
  });

  it("narrows stable member expressions after truthy checks", async () => {
    const source = await readSemanticFixtureSource("narrows-stable-member-expressions-after-truthy-checks");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows optional-chain receivers in successful comparison branches", async () => {
    const source = await readSemanticFixtureSource("narrows-optional-chain-receivers-in-successful-comparison-branches");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("keeps optional-chain receivers nullable when undefined can satisfy the branch", () => {
    const source = dedent`
      interface Context {
        state: string
        resume(): void
      }
      class AudioService {
        private static context: Context | null = null

        static install(): void {
          if (this.context?.state !== "suspended") this.context.resume()
        }
      }
    `;

    const messages = new Analysis(parseFile(tokenizeReader(source)))
      .getIssues()
      .map((issue) => issue.message);

    expect(messages).toContain("Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'");
  });

  it("narrows optional-chain receivers after an exiting inverse comparison guard", async () => {
    const source = await readSemanticFixtureSource("narrows-optional-chain-receivers-after-an-exiting-inverse-comparison-guard");

    expect(new Analysis(parseFile(tokenizeReader(source))).getIssues()).toEqual([]);
  });

  it("narrows nullable linked-list values in for conditions", async () => {
    const source = await readSemanticFixtureSource("narrows-nullable-linked-list-values-in-for-conditions");

    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("keeps compound smart casts after a continue guard", async () => {
    const source = await readSemanticFixtureSource("keeps-compound-smart-casts-after-a-continue-guard");

    expect(new Analysis(parseFile(tokenizeReader(source))).getIssues()).toEqual([]);
  });

  it("narrows identifiers after an early-return falsy guard", async () => {
    const source = await readSemanticFixtureSource("narrows-identifiers-after-an-early-return-falsy-guard");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows optional indexed values after an undefined throw guard", async () => {
    const source = await readSemanticFixtureSource("narrows-optional-indexed-values-after-an-undefined-throw-guard");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("reports unknown members inside optional chains after a nullable access narrows to unknown", () => {
    const source = dedent`
      interface NodeLike {
        firstChild: unknown
      }
      interface ElementLike {
        querySelector(value: string): ElementLike | null
        firstChild: NodeLike | null
      }
      let root: ElementLike
      root.querySelector(".demo")?.firstChild?.firstChild2?.test?.lol
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Property 'firstChild2' does not exist on type 'NodeLike | null | undefined'");
    expect(messages).toContain("Property 'test' does not exist on type 'unknown'");
    expect(messages).toContain("Property 'lol' does not exist on type 'unknown'");
  });

  it("infers imported static field types from external class initializers", () => {
    const source = dedent`
      import { Point } from "./geometry.vx"
      Point.origin.x
    `;
    const externalSource = dedent`
      export class Point(val x: int) {
        static origin = Point(0)
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const externalDeclarations = parseFile(tokenizeReader(externalSource)).body;
    const analysis = new Analysis(ast, {
      externalDeclarations,
      importedSymbols: new Map([["Point", { type: namedType("Point") }]])
    });

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("infers imported field types from external static factory calls", () => {
    const source = dedent`
      import { Scene } from "./scene.vx"
      const scene = Scene()
      scene.world.Destroy()
    `;
    const externalSource = dedent`
      export declare class World {
        static Create(): World
        Destroy(): void
      }
      export class Scene {
        readonly world = World.Create()
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const externalDeclarations = parseSource(externalSource, { language: "typescript" }).ast!.body;
    const analysis = new Analysis(ast, {
      externalDeclarations,
      importedSymbols: new Map([["Scene", { type: namedType("Scene") }]])
    });

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("uses the local jsx factory return type for jsx expression members", async () => {
    const source = await readSemanticFixtureSource("uses-the-local-jsx-factory-return-type-for-jsx-expression-members");

    const ast = parseFile(tokenizeReader(source, { jsx: true }));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);
    const symbols = new Map(analysis.getVisibleSymbolsAt(7, 5).map((symbol) => [symbol.name, symbol]));

    expect(messages).toEqual([]);
    expect(symbols.get("view")?.valueType).toBe("{ type: any, props: any, children: any[] }");
    expect(symbols.get("fragment")?.valueType).toBe("{ type: any, props: any, children: any[] }");
  });

  it("supports variadic runtime Console methods", async () => {
    const source = await readSemanticFixtureSource("supports-variadic-runtime-console-methods");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("infers generic rest tuple arguments for variadic container helpers", async () => {
    const source = await readSemanticFixtureSource("infers-generic-rest-tuple-arguments-for-variadic-container-helpers");

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("requires rest parameters to use array types", () => {
    const source = dedent`
      declare class Console {
        log(...a: any)
      }
      fun collect(...values: string) {
      }
    `;

    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Rest parameter 'a' must have an array type");
    expect(messages).toContain("Rest parameter 'values' must have an array type");
  });

  it("binds every identifier introduced by nested destructuring declarations", () => {
    const source = dedent`
      let { id, name :: displayName, nested :: { value = 1 }, ...rest } = source
      const [first, , third = 3, ...tail] = values
      displayName; value; rest; first; third; tail
      first = 4
    `.trimEnd();
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);

    for (const name of ["id", "displayName", "value", "rest", "first", "third", "tail"]) {
      expect(messages).not.toContain(`Undefined variable '${name}'`);
    }
    expect(messages).toContain("Cannot assign to 'first' because it is a constant");
  });

  it("resolves conditional indexed output types through inherited generic members", async () => {
    const source = await readSemanticFixtureSource("resolves-conditional-indexed-output-types-through-inherited-generic-members");
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("resolves conditional output aliases used with polymorphic this in inherited methods", async () => {
    const source = await readSemanticFixtureSource("resolves-conditional-output-aliases-used-with-polymorphic-this-in-inherited-methods");
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("maps conditional schema outputs across object shapes", () => {
    const source = dedent`
      namespace core {
        export interface SomeType { _zod: { output: unknown } }
        export type output<T> = T extends { _zod: { output: any } }
          ? T["_zod"]["output"]
          : unknown
      }
      interface Schema<Output = unknown> extends core.SomeType {
        _zod: { output: Output }
      }
      interface StringSchema extends Schema<string> {}
      type Shape = Record<string, core.SomeType>
      type ObjectOutput<T extends Shape> = {
        [K in keyof T]: core.output<T[K]>
      }
      interface ObjectSchema<T extends Shape> extends Schema<ObjectOutput<T>> {
        shape: T
      }
      type User = core.output<ObjectSchema<{ name: StringSchema }>>
      const user: User = { name: "Ada" }
      const upper: string = user.name.toUpperCase()
    `;
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);

    expect(messages).toEqual([]);
  });

  it("selects a generic method conditional return branch while preserving contextual this", () => {
    const source = dedent`
      interface Schema<Output = unknown> {
        parse(value: unknown): Output
      }
      interface NumberSchema extends Schema<number> {
        refine<Ch extends (arg: number) => unknown>(
          check: Ch
        ): Ch extends (arg: any) => arg is infer R
          ? this & Schema<R>
          : this
      }
      declare const schema: NumberSchema
      const refined = schema.refine((value) => value > 0)
      const result = refined.parse(1)
    `;
    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const messages = analysis.getIssues().map((issue) => issue.message);
    const resultLine = source.split("\n").findIndex((line) => line.includes("const result"));
    const symbols = symbolsOfVisibleSymbolsAt(source, resultLine, source.split("\n")[resultLine]!.length);

    expect(symbols.get("refined")?.valueType).toBe("NumberSchema");
    expect(symbols.get("result")?.valueType).toBe("number");
    expect(messages).toEqual([]);
  });

  it("preserves literal unions through mapped enum schema outputs", () => {
    const source = dedent`
      type EnumValue = string | number
      type EnumLike = Readonly<Record<string, EnumValue>>
      type ToEnum<T extends EnumValue> = { [K in T]: K }
      type EnumOutput<T extends EnumLike> = T[keyof T] & {}
      type DirectEntries = ToEnum<"admin" | "editor" | "user">
      type DirectOutput = EnumOutput<DirectEntries>
      const directRole: DirectOutput = "admin"
      type BroadEntries = ToEnum<string>
      const broadEntries: BroadEntries = { admin: "admin" }
      type InlineBroadOutput = { [K: string]: string }[keyof { [K: string]: string }]
      const inlineBroadRole: InlineBroadOutput = "admin"
      type EnumOutputRaw<T extends EnumLike> = T[keyof T]
      type BroadRawOutput = EnumOutputRaw<BroadEntries>
      const broadRawRole: BroadRawOutput = "admin"
      type BroadOutput = EnumOutput<BroadEntries>
      const broadRole: BroadOutput = "admin"
      namespace util {
        export type NamespacedToEnum<T extends EnumValue> = { [K in T]: K }
      }
      interface Internals<Output = unknown> { output: Output }
      interface Schema<Output = unknown> { _zod: Internals<Output> }
      interface EnumSchema<T extends EnumLike> extends Schema<EnumOutput<T>> {}
      declare fun enumSchema<T extends readonly string[]>(values: T): EnumSchema<ToEnum<T[number]>>
      type output<T> = T extends { _zod: { output: any } }
        ? T["_zod"]["output"]
        : unknown
      type ViaSchema = output<EnumSchema<ToEnum<string>>>
      const viaSchemaRole: ViaSchema = "admin"
      type ViaQualifiedSchema = output<EnumSchema<util.NamespacedToEnum<string>>>
      const viaQualifiedSchemaRole: ViaQualifiedSchema = "admin"
      const RoleSchema = enumSchema(["admin", "editor", "user"])
      type Role = output<typeof RoleSchema>
      const role: Role = "admin"
      const upper: string = role.toUpperCase()
    `;
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);
    const symbols = symbolsOfVisibleSymbolsAt(source, 20, 6);

    expect(symbols.get("RoleSchema")?.valueType).toContain("EnumSchema");
    expect(symbols.get("directRole")?.valueType).not.toContain("unknown");
    expect(symbols.get("broadEntries")?.valueType).toContain("[K: string]: string");
    expect(symbols.get("inlineBroadRole")?.valueType).toBe("string");
    expect(symbols.get("broadRawRole")?.valueType).toBe("string");
    expect(symbols.get("broadRole")?.valueType).toBe("string");
    expect(symbols.get("viaSchemaRole")?.valueType).toBe("string");
    expect(symbols.get("viaQualifiedSchemaRole")?.valueType).toBe("string");
    expect(symbols.get("role")?.valueType).toBe("string");
    expect(messages).toEqual([]);
  });

  it("treats unknown as the identity element in object intersections", () => {
    const source = dedent`
      type DirectOptions = unknown & { message?: string }
      const directOptions: DirectOptions = { message: "Expected an even number" }
      type Options = Partial<unknown & { message?: string }>
      const options: Options = { message: "Expected an even number" }
    `;
    const ast = parseFile(tokenizeReader(source));
    const messages = new Analysis(ast).getIssues().map((issue) => issue.message);

    const symbols = symbolsOfVisibleSymbolsAt(source, 3, 6);
    expect(symbols.get("directOptions")?.valueType).toContain("message");
    expect(symbols.get("options")?.valueType).toContain("message");
    expect(messages).toEqual([]);
  });

  it("accepts values for conservatively unresolved mapped parameter types", async () => {
    const source = await readSemanticFixtureSource("accepts-values-for-conservatively-unresolved-mapped-parameter-types");
    const ast = parseFile(tokenizeReader(source));

    expect(new Analysis(ast).getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("expands nested aliases after selecting a conditional indexed-array branch", () => {
    const source = dedent`
      declare class Schema<Output> { readonly _output: Output }
      declare class StringSchema extends Schema<string> {}
      type ArrayOutput<T extends Schema<any>, Cardinality extends "many" | "one"> =
        Cardinality extends "one" ? [T["_output"]] : T["_output"][]
      declare class ArraySchema<T extends Schema<any>, Cardinality extends "many" | "one">
        extends Schema<ArrayOutput<T, Cardinality>> {}
      type TypeOf<T extends Schema<any>> = T["_output"]
      type Infer<T extends Schema<any>> = TypeOf<T>
      type Tags = Infer<ArraySchema<StringSchema, "many">>
      const tags: Tags = ["types", "runtime"]
      const upper: string = tags[0].toUpperCase()
    `;
    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const symbols = new Map(analysis.getVisibleSymbolsAt(10, 6).map((symbol) => [symbol.name, symbol]));

    expect(symbols.get("tags")?.valueType).toBe("string[]");
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("defers mapped utility return types until generic method arguments are inferred", async () => {
    const source = await readSemanticFixtureSource("defers-mapped-utility-return-types-until-generic-method-arguments-are-inferred");
    const ast = parseFile(tokenizeReader(source));
    const analysis = new Analysis(ast);
    const symbols = new Map(analysis.getVisibleSymbolsAt(14, 6).map((symbol) => [symbol.name, symbol]));

    expect(symbols.get("picked")?.valueType).toContain("id: string");
    expect(symbols.get("picked")?.valueType).not.toContain("never");
    expect(symbols.get("partial")?.valueType).toContain("value: string");
    expect(symbols.get("patch")?.valueType).toContain("required: { value: string }");
    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("narrows generic result unions through boolean discriminants", async () => {
    const source = await readSemanticFixtureSource("narrows-generic-result-unions-through-boolean-discriminants");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("infers an identity type parameter from a conditional parameter branch", async () => {
    const source = await readSemanticFixtureSource("infers-an-identity-type-parameter-from-a-conditional-parameter-branch");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves tuple length indexed access to a numeric literal", () => {
    const source = dedent`
      declare function tupleLength<T extends readonly unknown[]>(value: T): T["length"]
      const length: 1 = tupleLength(["value"])
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("resolves indexed getter types through defaulted class type parameters", async () => {
    const source = await readSemanticFixtureSource("resolves-indexed-getter-types-through-defaulted-class-type-parameters");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("reports unresolved member types at their origin without treating explicit unknown as any", () => {
    const dependency = parseFile(tokenizeReader(dedent`
      export interface Broken { value: Missing["value"] }
      export interface Explicit { value: unknown }
    `));
    const source = dedent`
      import { Broken, Explicit } from "./types"
      declare const broken: Broken
      declare const explicit: Explicit
      broken.value.toString()
      const preserved: unknown = explicit.value
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)), {
      externalDeclarations: dependency.body
    });
    const messages = analysis.getIssues().map((issue) => issue.message);

    expect(messages).toContain("Type of member 'value' on type 'Broken' resolves to 'unknown'");
    expect(messages).not.toContain("Property 'toString' does not exist on type 'unknown'");
    expect(messages.filter((message) => message.includes("Explicit"))).toEqual([]);
  });

  it("resolves head and rest inference from tuple conditional aliases", async () => {
    const source = await readSemanticFixtureSource("resolves-head-and-rest-inference-from-tuple-conditional-aliases");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("accepts arrays as ArrayLike values", () => {
    const source = dedent`
      declare function nearest(values: ArrayLike<number>, target: number): int
      const result: int = nearest([1, 3, 5], 4)
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("accepts fixed callbacks for any rest callback contracts", async () => {
    const source = await readSemanticFixtureSource("accepts-fixed-callbacks-for-any-rest-callback-contracts");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("assigns extension providers through recursive readonly extension unions", async () => {
    const source = await readSemanticFixtureSource("assigns-extension-providers-through-recursive-readonly-extension-unions");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("accepts primitive type arguments with boxed structural constraints", async () => {
    const source = await readSemanticFixtureSource("accepts-primitive-type-arguments-with-boxed-structural-constraints");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("structurally assigns callable interfaces", async () => {
    const source = await readSemanticFixtureSource("structurally-assigns-callable-interfaces");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("infers through mutable and readonly collection interfaces without constructor recursion", () => {
    const source = dedent`
      declare function first<T>(values: ReadonlySet<T>): T | undefined
      const values = new Set<string>()
      const result: string | undefined = first(values)
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("uses callable interfaces as contextual callback values", async () => {
    const source = await readSemanticFixtureSource("uses-callable-interfaces-as-contextual-callback-values");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("removes never from callable result unions before numeric operators", async () => {
    const source = await readSemanticFixtureSource("removes-never-from-callable-result-unions-before-numeric-operators");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("bounds literal-dependency checks for recursive aliases", async () => {
    const source = await readSemanticFixtureSource("bounds-literal-dependency-checks-for-recursive-aliases");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("prefers overloads that contextually type unannotated callbacks", () => {
    const source = dedent`
      interface RequestBody { values: number[] }
      interface Request { json<T>(): Promise<T> }
      interface Context { req: Request }
      interface Router {
        <HandlerType>(path: string, handler: HandlerType): void;
        <Result>(path: string, handler: (context: Context) => Result): void;
      }
      declare const post: Router
      post("/sum", async (context) => {
        const body = await context.req.json<RequestBody>()
        const total: number = body.values.reduce((sum, value) => sum + value, 0)
      })
    `;
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

  it("filters fixed tuple-rest overloads by their argument counts", async () => {
    const source = await readSemanticFixtureSource("filters-fixed-tuple-rest-overloads-by-their-argument-counts");
    const analysis = new Analysis(parseFile(tokenizeReader(source)));

    expect(analysis.getIssues().map((issue) => issue.message)).toEqual([]);
  });

});
