import { readParitySource } from "../test/parityProtocol";
import { describe, expect, it } from "../test/expect";
import { transpile } from "./transpile";
import { compileSource } from "compiler/pipeline/compile";
import { ensureDomProgram } from "./domDeclarations";

const BASE64_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlqSegment(segment: string): number[] {
  const values: number[] = [];
  let index = 0;

  while (index < segment.length) {
    let result = 0;
    let shift = 0;
    let continuation = true;

    while (continuation && index < segment.length) {
      const char = segment[index] ?? "";
      index += 1;
      const digit = BASE64_DIGITS.indexOf(char);
      if (digit < 0) {
        throw new Error(`Invalid VLQ digit '${char}'`);
      }
      continuation = (digit & 32) !== 0;
      const payload = digit & 31;
      result += payload << shift;
      shift += 5;
    }

    const isNegative = (result & 1) === 1;
    const value = result >> 1;
    values.push(isNegative ? -value : value);
  }

  return values;
}

function decodeSourceLinesFromMappings(mappings: string): number[] {
  const lines = mappings.split(";");
  const sourceLines: number[] = [];
  let previousSourceLine = 0;

  for (const line of lines) {
    if (line.length === 0) {
      sourceLines.push(previousSourceLine);
      continue;
    }
    const firstSegment = line.split(",")[0] ?? "";
    const decoded = decodeVlqSegment(firstSegment);
    const sourceLineDelta = decoded[2] ?? 0;
    previousSourceLine += sourceLineDelta;
    sourceLines.push(previousSourceLine);
  }

  return sourceLines;
}

describe("transpile", () => {
  it("reports parse, analysis, and emission timings for single-file compilation", () => {
    const events: Array<{ phase: string; elapsedMs: number }> = [];

    const result = transpile("const value = 1", {
      sourceFilePath: "/tmp/profile.ts",
      emitSourceMap: false,
      profile: (event) => events.push(event)
    });

    expect(result.errors).toEqual([]);
    expect(events.map((event) => event.phase)).toEqual(["parse", "analysis", "emit"]);
    expect(events.every((event) => event.elapsedMs >= 0)).toBe(true);
  });

  it("can emit valid TypeScript while retaining semantic diagnostics only when type checking is enabled", () => {
    const source = "const value: MissingType = 1; console.log(value)";

    const checked = transpile(source, {
      sourceFilePath: "/tmp/demo.ts",
      emitSourceMap: false
    });
    const transpileOnly = transpile(source, {
      sourceFilePath: "/tmp/demo.ts",
      emitSourceMap: false,
      typeCheck: false
    });

    expect(checked.errors.length).toBeGreaterThan(0);
    expect(transpileOnly.errors).toEqual([]);
    expect(transpileOnly.diagnostics).toEqual([]);
    expect(transpileOnly.code).toContain("const value = 1;");
    expect(transpileOnly.code).toContain("console.log(value);");
  });

  it("keeps an asserted object literal parenthesized in a concise arrow body", () => {
    const result = transpile(
      'const values = [1].map((value) => ({ kind: "item", value } as const))',
      {
        sourceFilePath: "/tmp/demo.ts",
        emitSourceMap: false,
        typeCheck: false
      }
    );

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('(value) => ({kind: "item", value})');
  });

  it("returns a source map for successful transpilation", () => {
    const source = "let value = 1\nlet doubled = value * 2";
    const result = transpile(source, {
      sourceFilePath: "/tmp/demo.vx",
      outputFilePath: "/tmp/demo.js"
    });

    expect(result.errors).toEqual([]);
    expect(result.sourceMap).toBeDefined();
    const sourceMap = JSON.parse(result.sourceMap ?? "{}") as {
      version: number;
      file: string;
      sources: string[];
      sourcesContent: string[];
      mappings: string;
    };
    expect(sourceMap.version).toBe(3);
    expect(sourceMap.file).toBe("demo.js");
    expect(sourceMap.sources).toEqual(["demo.vx"]);
    expect(sourceMap.sourcesContent).toEqual([source]);
    expect(sourceMap.mappings.length).toBeGreaterThan(0);
  });

  it("can skip source map generation for internal hot paths", () => {
    const result = transpile("let value = 1\nvalue += 2\n", {
      emitSourceMap: false
    });

    expect(result.errors).toEqual([]);
    expect(result.sourceMap).toBe(undefined);
    expect(result.code).toContain("let value = 1;");
  });

  it("rewrites vexa for-in loops to JavaScript for-of with const iterator", async () => {
    const source = await readParitySource("transpilation/rewrites-vexa-for-in-loops-to-javascript-for-of-with-const-iterator.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("for (const n of [1, 2, 3]) {");
    expect(result.code).toContain("console.log(n)");
  });

  it("optimizes inclusive range iteration inside for loops to a classic for loop", async () => {
    const source = await readParitySource("transpilation/optimizes-inclusive-range-iteration-inside-for-loops-to-a-classic-for-.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("for (let a = 0; a <= 10; a++) console.log(a)");
  });

  it("optimizes exclusive range iteration inside for loops to a classic for loop", async () => {
    const source = await readParitySource("transpilation/optimizes-exclusive-range-iteration-inside-for-loops-to-a-classic-for-.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("for (let a = 0; a < 10; a++) console.log(a)");
  });

  it("supports conservative target mode without lowering optimizations", () => {
    const source = "for (a of 0 ..< 3) console.log(a)";

    const conservative = transpile(source, { target: "conservative" });
    const optimized = transpile(source, { target: "optimized" });

    expect(conservative.errors).toEqual([]);
    expect(optimized.errors).toEqual([]);
    expect(conservative.code).toContain(
      "for (const a of (function*(s, e) { for (let n = s; n < e; n++) yield n })(0, 3)) console.log(a);"
    );
    expect(optimized.code).toContain("for (let a = 0; a < 3; a++) console.log(a);");
  });

  it("emits generator-based inclusive range expression outside for loops", async () => {
    const source = await readParitySource("transpilation/emits-generator-based-inclusive-range-expression-outside-for-loops.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain(
      "let values = (function*(s, e) { for (let n = s; n <= e; n++) yield n })(0, 10);"
    );
  });

  it("emits generator-based exclusive range expression outside for loops", async () => {
    const source = await readParitySource("transpilation/emits-generator-based-exclusive-range-expression-outside-for-loops.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain(
      "let values = (function*(s, e) { for (let n = s; n < e; n++) yield n })(0, 10);"
    );
  });

  it("wraps long arithmetic with BigInt.asIntN(64, ...)", async () => {
    const source = await readParitySource("transpilation/wraps-long-arithmetic-with-bigint-asintn-64.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let a = 10n;");
    expect(result.code).toContain("let b = 20n;");
    expect(result.code).toContain("let c = BigInt.asIntN(64, a + b);");
  });

  it("supports template literals with interpolation", async () => {
    const source = await readParitySource("transpilation/supports-template-literals-with-interpolation.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let msg = \"hello \" + name + \"\";");
  });

  it("supports VexaScript shorthand template interpolation", async () => {
    const source = await readParitySource("transpilation/supports-vexascript-shorthand-template-interpolation.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('let msg = "" + x + ", " + y + "";');
  });

  it("requires braces for template interpolation in TypeScript files", () => {
    const source = "const name = 'world'\nconst shorthand = `hello $name`\nconst standard = `hello ${name}`";

    const result = transpile(source, { sourceFilePath: "input.ts" });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('const shorthand = "hello $name";');
    expect(result.code).toContain('const standard = "hello " + name + "";');
  });

  it("preserves class-call instantiation when preserving source line offsets", () => {
    const source = "class Point(val x: number)\n\nlet point = Point(1)";

    const result = transpile(source, { preserveSourceLineOffsets: true });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let point = new Point(1);");
  });

  it("emits constructor-only DOM globals with new when they are called", async () => {
    const dom = await ensureDomProgram();
    const result = transpile('const sound = Audio("sound.mp3")', {
      ambientDeclarations: dom.body
    });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('const sound = new Audio("sound.mp3");');
  });

  it("preserves callable runtime constructors without forced new", async () => {
    const source = await readParitySource("transpilation/preserves-callable-runtime-constructors-without-forced-new.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const flag = Boolean(0);");
  });

  it("emits TypeScript private fields and accesses", () => {
    const source = [
      "class Counter {",
      "  #value = 1",
      "  read(): number { return this.#value }",
      "}",
      "const counter = Counter()",
      "counter.read()"
    ].join("\n");

    const result = transpile(source, { target: "conservative", parserOptions: { language: "typescript" } });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("#value = 1;");
    expect(result.code).toContain("return this.#value;");
  });

  it("accepts globalThis assertions with intersection object types", () => {
    const source = "const host = globalThis as typeof globalThis & { document?: { createElement(tagName: string): string } }";

    const result = transpile(source, {
      target: "conservative",
      parserOptions: { language: "typescript" }
    });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const host = globalThis;");
  });

  it("maps emitted lines to original source lines when declarations are omitted", () => {
    const source = [
      "declare class Console {",
      "  log(a: number)",
      "}",
      "",
      "declare var console: Console",
      "",
      "console.log(42)",
      "",
      "declare class Error",
      "",
      "try {",
      "  throw new Error();",
      "} catch (e) {",
      "  console.log(e);",
      "}"
    ].join("\n");

    const result = transpile(source, {
      sourceFilePath: "/tmp/sample.vx",
      outputFilePath: "/tmp/sample.js",
      target: "conservative"
    });
    expect(result.errors).toEqual([]);
    expect(result.sourceMap).toBeDefined();

    const sourceMap = JSON.parse(result.sourceMap ?? "{}") as { mappings: string };
    const mappedSourceLines = decodeSourceLinesFromMappings(sourceMap.mappings);
    const emittedLines = result.code.split("\n");
    const throwLine = emittedLines.findIndex((line) => line.includes("throw new Error()"));

    expect(mappedSourceLines[0]).toBe(6); // console.log(42) source line (0-based)
    expect(throwLine).toBeGreaterThanOrEqual(0);
    expect(mappedSourceLines[throwLine]).toBe(11); // throw new Error() source line (0-based)
  });

  it("can preserve source line offsets in emitted runtime code", () => {
    const source = [
      "declare class Console {",
      "  log(a: number)",
      "}",
      "",
      "declare var console: Console",
      "",
      "declare class Error",
      "",
      "console.log(42)",
      "",
      "try {",
      "  throw new Error();",
      "} catch (e) {",
      "  console.log(e)",
      "}"
    ].join("\n");

    const result = transpile(source, {
      target: "conservative",
      preserveSourceLineOffsets: true
    });
    expect(result.errors).toEqual([]);

    const emittedLines = result.code.split("\n");
    const throwLine = emittedLines.findIndex((line) => line.includes("throw new Error()"));
    expect(throwLine).toBe(11); // 0-based line alignment with source
  });

  it("lowers defer to try/finally over the rest of the block", async () => {
    const source = await readParitySource("transpilation/lowers-defer-to-try-finally-over-the-rest-of-the-block.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const file = open();");
    expect(result.code).toContain("try {");
    expect(result.code).toContain("return file.read();");
    expect(result.code).toContain("finally {");
    expect(result.code).toContain("file.close();");
  });

  it("runs multiple defers in reverse order", async () => {
    const source = await readParitySource("transpilation/runs-multiple-defers-in-reverse-order.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    const secondIndex = result.code.indexOf("console.log(\"second\")");
    const firstIndex = result.code.indexOf("console.log(\"first\")");
    expect(secondIndex).toBeGreaterThanOrEqual(0);
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(secondIndex).toBeLessThan(firstIndex);
  });


  it("auto-awaits Promise-typed statements inside sync functions", async () => {
    const source = await readParitySource("transpilation/auto-awaits-promise-typed-statements-inside-sync-functions.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // sync functions are emitted as async functions.
    expect(result.code).toContain("async function fetchValue() {");
    expect(result.code).toContain("async function main() {");
    // Promise-typed initializers, assignments and expression statements are awaited automatically.
    expect(result.code).toContain("let x = await fetchValue();");
    expect(result.code).toContain("x = await fetchValue();");
    expect(result.code).toContain("await fetchValue();");
    // The auto-awaited value is observed as the unwrapped type, so arithmetic type-checks.
    expect(result.code).toContain("return x + 10;");
  });

  it("auto-awaits Promise-typed subexpressions anywhere inside sync functions", async () => {
    const source = await readParitySource("transpilation/auto-awaits-promise-typed-subexpressions-anywhere-inside-sync-function.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // Call arguments, operands, nested calls and array elements are all awaited.
    expect(result.code).toContain("use(await fetchValue(), await fetchValue());");
    expect(result.code).toContain("let total = await fetchValue() + add(await fetchValue(), 2);");
    expect(result.code).toContain("let arr = [await fetchValue(), 3];");
  });

  it("auto-awaits a Promise receiver before a member call but not for then/catch/finally", async () => {
    const source = await readParitySource("transpilation/auto-awaits-a-promise-receiver-before-a-member-call-but-not-for-then-c.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // Calling a method of the resolved value awaits the receiver first.
    expect(result.code).toContain("let v = (await fetchBox()).value();");
    // Accessing `.then` keeps the Promise: the receiver is not awaited.
    expect(result.code).toContain("fetchValue().then(use);");
  });

  it("suppresses auto-await with the go operator and only auto-awaits inside sync functions", async () => {
    const source = await readParitySource("transpilation/suppresses-auto-await-with-the-go-operator-and-only-auto-awaits-inside.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // `go` keeps the Promise, so no await is emitted, including inside call arguments.
    expect(result.code).toContain("let p = fetchValue();");
    expect(result.code).toContain("use(fetchValue());");
    expect(result.code).not.toContain("await fetchValue()");
    // Nested plain (non-async-like) functions do not auto-await.
    expect(result.code).toContain("let r = fetchValue();");
  });

  it("does not auto-await inside async functions (async behaves like TypeScript)", async () => {
    const source = await readParitySource("transpilation/does-not-auto-await-inside-async-functions-async-behaves-like-typescri.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // Auto-await is a `sync`-only feature; `async` requires explicit `await`, so no implicit
    // `await` is inserted here.
    expect(result.code).toContain("let x = fetchValue();");
    expect(result.code).not.toContain("await fetchValue()");
  });

  it("applies sync and async semantics inside modified tail lambdas", async () => {
    const source = await readParitySource("transpilation/applies-sync-and-async-semantics-inside-modified-tail-lambdas.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('testSync("sync", async (it) => await fetchValue());');
    expect(result.code).toContain('testAsync("async", async (it) => fetchValue());');
  });

  it("does not detach overloaded native-style methods while checking sync auto-await", async () => {
    const source = `sync fun example() {
  val app = document.querySelector("#app")!
}`;

    const result = transpile(source, { ambientDeclarations: (await ensureDomProgram()).body });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('const app = document.querySelector("#app");');
    expect(result.code).not.toContain("await document.querySelector");
  });

  it("does not auto-await bare local variable or parameter references", async () => {
    const source = await readParitySource("transpilation/does-not-auto-await-bare-local-variable-or-parameter-references.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // A Promise produced inline by a call is awaited.
    expect(result.code).toContain("let inline = await demo2();");
    // A Promise stored in a local variable keeps its Promise type: references are not awaited.
    expect(result.code).toContain("let stored = demo2();");
    expect(result.code).toContain("let alias = stored;");
  });

  it("mangles overloaded function implementations and rewrites typed calls", async () => {
    const source = await readParitySource("transpilation/mangles-overloaded-function-implementations-and-rewrites-typed-calls.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("function describe$$int(value) {");
    expect(result.code).toContain("function describe$$string(value) {");
    expect(result.code).toContain("let a = describe$$int(1);");
    expect(result.code).toContain('let b = describe$$string("x");');
  });

  it("emits operator overload methods and lowers matching binary expressions", async () => {
    const source = await readParitySource("transpilation/emits-operator-overload-methods-and-lowers-matching-binary-expressions.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("operator$plus$$Point(other) {");
    expect(result.code).toContain("let c = a.operator$plus$$Point(b);");
  });

  it("lowers compound assignments through matching operator overloads", () => {
    const source = [
      "class Point(val x: number, val y: number) {",
      "  operator+(other: Point): Point { return new Point(this.x + other.x, this.y + other.y) }",
      "}",
      "class View(var position: Point)",
      "let view = new View(new Point(1, 2))",
      "view.position += new Point(3, 4)"
    ].join("\n");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("view.position = view.position.operator$plus$$Point(new Point(3, 4));");
  });

  it("does not route concrete member properties through mismatched extension properties", async () => {
    const source = await readParitySource("transpilation/does-not-route-concrete-member-properties-through-mismatched-extension.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("return delta.seconds;");
    expect(result.code).toContain("const number$$seconds = ($this) => new Duration($this * 1000);");
  });

  it("lowers unary operator overloads before surrounding binary expressions", async () => {
    const source = await readParitySource("transpilation/lowers-unary-operator-overloads-before-surrounding-binary-expressions.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain(
      "console.log(new Point(1, 2).operator$minus$$void().operator$plus$$Point(new Point(3, 4).operator$star$$number(2)));"
    );
  });

  it("emits extension operator methods and lowers matching binary expressions", async () => {
    const source = await readParitySource("transpilation/emits-extension-operator-methods-and-lowers-matching-binary-expression.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    // Extension operators are emitted as standalone receiver-mangled functions
    // whose first parameter is the receiver, and binary expressions lower to a
    // plain call rather than a prototype method call.
    expect(result.code).toContain("function Point$$operator$plus$$Point($this, other) {");
    expect(result.code).toContain("return new Point($this.x + other.x, $this.y + other.y);");
    expect(result.code).toContain("let c = Point$$operator$plus$$Point(a, b);");
  });

  it("resolves cross-file classes and operators from externalDeclarations", () => {
    const declarationSource = [
      "class Point(val x: number, val y: number) {}",
      "fun Point.operator+(other: Point): Point => Point(x + other.x, y + other.y)"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;

    const source = [
      'import { Point, operator+ } from "./other"',
      "const sum = Point(1, 2) + Point(3, 4)"
    ].join("\n");

    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain(
      "const sum = Point$$operator$plus$$Point(new Point(1, 2), new Point(3, 4));"
    );
  });

  it("rewrites cross-file extension operator imports to emitted runtime names", () => {
    const declarationSource = [
      "export class Point(val x: number, val y: number)",
      "export fun Point.operator+(other: Point): Point => Point(x + other.x, y + other.y)"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;

    const source = [
      'import { Point, operator+ } from "./other"',
      "const sum = Point(1, 2) + Point(3, 4)"
    ].join("\n");

    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { Point, Point$$operator$plus$$Point } from "./other";');
    expect(result.code).toContain(
      "const sum = Point$$operator$plus$$Point(new Point(1, 2), new Point(3, 4));"
    );
  });

  it("rewrites cross-file extension method imports to emitted runtime names", () => {
    const declarationSource = [
      "export class Point(val x: number, val y: number)",
      "export fun Point.distanceTo(other: Point): number => x - other.x + (y - other.y)"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;

    const source = [
      'import { Point, distanceTo } from "./other"',
      "const distance = Point(1, 2).distanceTo(Point(3, 4))"
    ].join("\n");

    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { Point, Point$$distanceTo$$Point } from "./other";');
    expect(result.code).toContain(
      "const distance = Point$$distanceTo$$Point(new Point(1, 2), new Point(3, 4));"
    );
  });

  it("keeps local same-name extension runtime bindings out of imports", () => {
    const declarationSource = [
      "export class Element(val tagName: string)",
      "export fun Element.addTo(other: Element): void {}"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;

    const source = [
      'import { Element, addTo } from "./extensions"',
      "class Object3D(val visible: boolean)",
      "fun Object3D.addTo(other: Object3D): void {}",
      'Element("main").addTo(Element("body"))',
      "Object3D(true).addTo(Object3D(false))"
    ].join("\n");

    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { Element, Element$$addTo$$Element } from "./extensions";');
    expect(result.code).not.toContain(
      'import { Element, Element$$addTo$$Element, Object3D$$addTo$$Object3D } from "./extensions";'
    );
    expect(result.code).toContain("function Object3D$$addTo$$Object3D($this, other) {");
    expect(result.code).toContain("Element$$addTo$$Element(new Element(\"main\"), new Element(\"body\"));");
    expect(result.code).toContain("Object3D$$addTo$$Object3D(new Object3D(true), new Object3D(false));");
  });

  it("rewrites imported overloaded function calls to their runtime-mangled bindings", () => {
    const declarationSource = [
      "export function describe(value: int): string { return `int:${value}` }",
      "export function describe(value: string): string { return `string:${value}` }"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;

    const source = [
      'import { describe } from "./other"',
      'const values = `${describe(4)}:${describe("x")}`'
    ].join("\n");

    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { describe$$int, describe$$string } from "./other";');
    expect(result.code).toContain('const values = "" + describe$$int(4) + ":" + describe$$string("x") + "";');
  });

  it("calls other extension methods on the same receiver type without this.", () => {
    const source = `class Counter(val value: int) {}
fun Counter.doubled(): int { return value + value }
fun Counter.tripled(): int { return doubled() + value }`;
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("function Counter$$doubled$$void($this) {");
    expect(result.code).toContain("return $this.value + $this.value;");
    expect(result.code).toContain("function Counter$$tripled$$void($this) {");
    expect(result.code).toContain("Counter$$doubled$$void($this)");
  });

  it("qualifies inherited interface methods without this. in extension functions", async () => {
    const source = await readParitySource("transpilation/qualifies-inherited-interface-methods-without-this-in-extension-functi.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("this.baseMethod()");
    expect(result.code).toContain("this.childMethod()");
    expect(result.code).toContain("this.baseProp");
  });

  it("qualifies unqualified class and extension members with their receiver", async () => {
    const source = await readParitySource("transpilation/qualifies-unqualified-class-and-extension-members-with-their-receiver.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("return this.value + amount;");
    expect(result.code).toContain("identity(value) {\nreturn value;");
    // Named extension methods are emitted as standalone receiver-mangled
    // functions with a `$this` receiver parameter.
    expect(result.code).toContain("function Counter$$doubled$$void($this) {");
    expect(result.code).toContain("return $this.value + $this.value;");
    expect(result.code).toContain("const Counter$$next = ($this) => $this.increment(1);");
  });

  it("lowers named extension method calls to standalone receiver-mangled functions", async () => {
    const source = await readParitySource("transpilation/lowers-named-extension-method-calls-to-standalone-receiver-mangled-fun.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("function Counter$$plus$$int($this, amount) {");
    expect(result.code).toContain("return $this.value + amount;");
    expect(result.code).toContain("let total = Counter$$plus$$int(counter, 2);");
  });

  it("lowers chain expressions to statements that return the receiver", async () => {
    const source = await readParitySource("transpilation/lowers-chain-expressions-to-statements-that-return-the-receiver.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const badge = (($$chain_0) => { $$chain_0.point = 7; $$chain_0.beginFill(1); $$chain_0.endFill(); return $$chain_0; })(new Badge());");
  });

  it("lowers imported extension method calls using the imported receiver runtime name", () => {
    const declarationSource = [
      "export class View {}",
      "export class Container {}",
      "export fun View.addTo(container: Container): void {}"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;
    const source = `import { View, Container, addTo } from "./view-utils"
class Graphics extends View {}
val badge = Graphics()
val stage = Container()
badge.addTo(stage)`;
    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { View, Container, View$$addTo$$Container } from "./view-utils";');
    expect(result.code).toContain("View$$addTo$$Container(badge, stage);");
    expect(result.code).not.toContain("Graphics$$addTo");
  });

  it("lowers chain expressions with imported extension method calls", () => {
    const declarationSource = [
      "export class View {}",
      "export class Container<T> {}",
      "export fun View.addTo(container: Container<any>): void {}"
    ].join("\n");
    const externalDeclarations = compileSource(declarationSource).ast!.body;
    const source = `import { View, Container, addTo } from "./view-utils"
class Graphics extends View {}
val stage = Container()
val badge = Graphics()
  ..addTo(stage)`;
    const result = transpile(source, { target: "conservative", externalDeclarations });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { View, Container, View$$addTo$$Container$any } from "./view-utils";');
    expect(result.code).toContain("const badge = (($$chain_0) => { View$$addTo$$Container$any($$chain_0, stage); return $$chain_0; })(new Graphics());");
    expect(result.code).not.toContain("Graphics$$addTo");
  });

  it("preserves operand kinds for slash and lowers explicit integer operations", () => {
    const source = `let a: int = 9i
let b: int = 4i
let product: int = a * b
let ratio = a / b
let bigintRatio = 9n / 4n
let longRatio = 9L / 4L
const fixedStep = 1 / 60
const quotient = 1 \\ 60
const typedQuotient = 1i / 60i
const converted = int(4.9)`;
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let product = Math.imul(a, b);");
    expect(result.code).toContain("let ratio = (a / b) | 0;");
    expect(result.code).toContain("let bigintRatio = 9n / 4n;");
    expect(result.code).toContain("let longRatio = BigInt.asIntN(64, 9n / 4n);");
    expect(result.code).toContain("const fixedStep = 1 / 60;");
    expect(result.code).toContain("const quotient = (1 / 60) | 0;");
    expect(result.code).toContain("const typedQuotient = (1 / 60) | 0;");
    expect(result.code).toContain("const converted = (4.9 | 0);");
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain("Integer literal division 1 \\ 60 truncates to 0");
    expect(result.warnings[1]).toContain("Integer literal division 1i / 60i truncates to 0");
  });

  it("emits code with a warning when an override modifier is missing", async () => {
    const result = transpile(await readParitySource("transpilation/emits-code-with-a-warning-when-an-override-modifier-is-missing.vx"));

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("class Demo extends Base");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain(
      "Member 'run' must be declared with 'override' because it overrides a member from a base class or interface"
    );
  });

  it("mangles and lowers extension properties", async () => {
    const source = await readParitySource("transpilation/mangles-and-lowers-extension-properties.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("export const number$$milliseconds = ($this) => new Duration($this);");
    expect(result.code).toContain("const duration = number$$milliseconds(10);");
  });

  it("mangles imported extension properties", () => {
    const source = `import { milliseconds } from "./duration"
val duration = 10.milliseconds`;
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { number$$milliseconds } from "./duration";');
    expect(result.code).toContain("const duration = number$$milliseconds(10);");
  });

  it("discovers imported extension properties in nested statements", () => {
    const source = `import { milliseconds } from "./duration"
if (true) {
  val duration = 10.milliseconds
}`;
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('import { number$$milliseconds } from "./duration";');
    expect(result.code).toContain("const duration = number$$milliseconds(10);");
  });

  it("emits contextually resolved brace arguments and equivalent type checks", async () => {
    const source = await readParitySource("transpilation/emits-contextually-resolved-brace-arguments-and-equivalent-type-checks.vx");
    const result = transpile(source);
    expect(result.errors).toEqual([]);
    expect(result.code).toContain("transform((it) => it)");
    expect(result.code).toContain("transform((value) => value + 1)");
    expect(result.code).toContain("consume({it})");
    expect(result.code).toContain("cat instanceof Cat");
    expect(result.code.match(/cat instanceof Cat/g)?.length).toBe(2);
    expect(result.code).toContain('typeof primitive === "string"');
    expect(result.code).not.toContain("primitive instanceof string");
  });

  it("inlines @JsInline functions and substitutes arguments and defaults", async () => {
    const source = await readParitySource("transpilation/inlines-jsinline-functions-and-substitutes-arguments-and-defaults.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toBe('((function test() { (() => {\nif (!(1 == 1)) throw new Error(("assert failed"));\n})() })());');
  });

  it("renames declarations and references with @JsName", () => {
    const source = `@JsName("clamp01")
function clampUnit(value: number): number { return value }
clampUnit(2)`;

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("function clamp01(value)");
    expect(result.code).toContain("clamp01(2);");
    expect(result.code).not.toContain("clampUnit");
  });

  it("renames classes with @JsName without touching member access", async () => {
    const source = await readParitySource("transpilation/renames-classes-with-jsname-without-touching-member-access.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("class rgba");
    expect(result.code).toContain("new rgba(1)");
    expect(result.code).toContain("c.value");
    expect(result.code).not.toContain("Color");
  });

  it("emits named call arguments in the callee's positional order", async () => {
    const source = await readParitySource("semantics/accepts-named-arguments-matched-to-their-parameters.input");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('connect("localhost", 8080)');
  });

  it("supports mixing positional and named call arguments", async () => {
    const source = await readParitySource("transpilation/supports-mixing-positional-and-named-call-arguments.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('connect("localhost", 8080)');
  });

  it("reorders named constructor arguments for new expressions", async () => {
    const source = await readParitySource("transpilation/reorders-named-constructor-arguments-for-new-expressions.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("new Point(1, 2)");
  });

  it("transpiles embedded XML/JSX to the default React runtime", async () => {
    const result = transpile(await readParitySource("transpilation/transpiles-embedded-xml-jsx-to-the-default-react-runtime.vx"));
    expect(result.errors).toEqual([]);
    expect(result.code).toContain('React.createElement("div", null, "hi")');
  });

  it("honors configurable jsxFactory and jsxFragmentFactory options", () => {
    const result = transpile("const view = <><span/></>\n", {
      jsxFactory: "h",
      jsxFragmentFactory: "Fragment"
    });
    expect(result.errors).toEqual([]);
    expect(result.code).toContain('h(Fragment, null, h("span", null))');
  });

  it("binds automatic JSX runtime factories in standalone ESM transforms", () => {
    const result = transpile("const view = <><span/></>\n", {
      moduleFormat: "esm",
      jsxFactory: "__vexaJsxFactory",
      jsxFragmentFactory: "__vexaJsxFragment",
      jsxImportSource: "preact"
    });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain(
      'import { h as __vexaJsxFactory, Fragment as __vexaJsxFragment } from "preact";'
    );
    expect(result.code).toContain('__vexaJsxFactory(__vexaJsxFragment, null, __vexaJsxFactory("span", null))');
  });


  it("lowers delegated variables through type-directed getter and setter shapes", async () => {
    const source = await readParitySource("transpilation/lowers-delegated-variables-through-type-directed-getter-and-setter-sha.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const __$delegate_nvalue = useState(0);");
    expect(result.code).toContain("__$delegate_nvalue[1](__$delegate_nvalue[0] + 1);");
    expect(result.code).toContain("__$delegate_nvalue[1](__$delegate_nvalue[0] + 1);");
    expect(result.code).toContain("const __$delegate_value = useState(10);");
    expect(result.code).toContain("__$delegate_value[1](__$delegate_value[0] + 1);");
    expect(result.code).toContain("let result = __$delegate_nvalue[0];");
    expect(result.code).toContain("return [value, (newValue) => {");
    expect(result.code).toContain("value = newValue;");
  });

  it("scopes delegated variable rewrites and lowers object shorthand reads", () => {
    const source = [
      "fun useState(value: number) {",
      "  return [value, (newValue: number) => { value = newValue }]",
      "}",
      "fun readPlain() {",
      "  const count = 7",
      "  return count",
      "}",
      "fun App() {",
      "  let count by useState(0)",
      "  fun increment() { count++ }",
      "  const counter = { count, increment }",
      "  return counter",
      "}"
    ].join("\n");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("function readPlain() {\nconst count = 7;\nreturn count;");
    expect(result.code).toContain("const counter = {count: __$delegate_count[0], increment};");
    expect(result.code).toContain("__$delegate_count[1](__$delegate_count[0] + 1);");
  });

  it("reports an error when ++ is applied to a non-numeric type", () => {
    const source = `class Foo(val x: int) {}
let f = Foo(1i)
f++`;
    const result = transpile(source);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("Operator '++' cannot be applied to type 'Foo'");
  });

  it("does not report duplicate declaration for a class with both get and set accessors", async () => {
    const source = await readParitySource("transpilation/does-not-report-duplicate-declaration-for-a-class-with-both-get-and-se.vx");
    const result = transpile(source);
    expect(result.errors).toEqual([]);
  });

  it("delegates a variable to a class instance via its value getter/setter", async () => {
    const source = await readParitySource("transpilation/delegates-a-variable-to-a-class-instance-via-its-value-getter-setter.vx");
    const result = transpile(source);
    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const __$delegate_c = new Counter(0);");
    expect(result.code).toContain("__$delegate_c.value = __$delegate_c.value + 1;");
    expect(result.code).toContain("__$delegate_c.value = __$delegate_c.value + 5;");
  });

  it("supports delegated variables backed by getter functions and value objects", async () => {
    const source = await readParitySource("transpilation/supports-delegated-variables-backed-by-getter-functions-and-value-obje.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const __$delegate_fromFunction = () => stored;");
    expect(result.code).toContain("const __$delegate_fromObject = {value: 2};");
    expect(result.code).toContain("__$delegate_fromObject.value = __$delegate_fromObject.value + __$delegate_fromFunction();");
    expect(result.code).toContain("__$delegate_fromObject.value = __$delegate_fromObject.value + 1;");
    expect(result.code).toContain("let result = __$delegate_fromObject.value;");
  });

  it("lowers property references to delegate-compatible value objects", async () => {
    const source = await readParitySource("transpilation/lowers-property-references-to-delegate-compatible-value-objects.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("const property = (($$propertyReceiver_");
    expect(result.code).toContain("name: \"x\"");
    expect(result.code).toContain("get value() { return $$propertyReceiver_");
    expect(result.code).toContain("set value(__$propertyValue) { $$propertyReceiver_");
    expect(result.code).toContain("__$delegate_x.value = __$delegate_x.value + 2;");
    expect(result.code).toContain("let result = __$delegate_x.value;");
    expect(result.code).toContain("let direct = property.value;");
  });

  it("lowers property reference index operator extensions", async () => {
    const source = await readParitySource("transpilation/lowers-property-reference-index-operator-extensions.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("Property$$operator$get$$number$$number(");
  });

  it("emits for await when iterating a sync generator result through the full pipeline", async () => {
    const source = await readParitySource("transpilation/emits-for-await-when-iterating-a-sync-generator-result-through-the-ful.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("for await (const v of gen)");
  });

  it("emits for await for a class that implements Symbol.asyncIterator", async () => {
    const source = await readParitySource("transpilation/emits-for-await-for-a-class-that-implements-symbol-asynciterator.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("for await (const item of stream)");
  });

  it("ranges non-iterable for-of diagnostics over the source expression", async () => {
    const result = transpile(await readParitySource("semantics/reports-a-non-iterable-for-of-source-on-the-source-expression.input"));

    expect(result.errors).toEqual(["Type 'number' is not iterable at 1:14"]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        line: 1,
        column: 14,
        endColumn: 16,
        message: "Type 'number' is not iterable"
      })
    ]);
  });

  it("emits the three-way comparison (spaceship) operator for primitive operands", async () => {
    const result = transpile(await readParitySource("transpilation/emits-the-three-way-comparison-spaceship-operator-for-primitive-operan.vx"));

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let order = (($l, $r) => $l < $r ? -1 : $l > $r ? 1 : 0)(1, 2);");
  });

  it("dispatches an overloaded spaceship operator to its method", async () => {
    const source = await readParitySource("transpilation/dispatches-an-overloaded-spaceship-operator-to-its-method.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("operator$spaceship$$Vec(other)");
    expect(result.code).toContain("let order = new Vec(1).operator$spaceship$$Vec(new Vec(2));");
  });

  it("derives comparison operators from a spaceship overload", async () => {
    const source = await readParitySource("transpilation/derives-comparison-operators-from-a-spaceship-overload.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let lt = (new Money(1).operator$spaceship$$Money(new Money(2)) < 0);");
    expect(result.code).toContain("let eq = (new Money(1).operator$spaceship$$Money(new Money(2)) == 0);");
  });

  it("derives != from an equality overload", async () => {
    const source = await readParitySource("transpilation/derives-from-an-equality-overload.vx");

    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("let ne = !(new Tag(\"a\").operator$equals$$Tag(new Tag(\"b\")));");
  });

  it("lowers FFILibrary classes to Deno FFI with a portable adapter fallback", async () => {
    const source = await readParitySource("foreign-interface/library.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("globalThis.Deno?.dlopen");
    expect(result.code).toContain("globalThis.VexaFFI?.open");
    expect(result.code).toContain('abs: { parameters: ["i32"], result: "i32" }');
    expect(result.code).toContain("return __vexa_library().symbols.abs(value);");
  });

  it("uses FFIName for the imported symbol and the method name at call sites", async () => {
    const source = await readParitySource("foreign-interface/renamed-symbol.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('Abs: { name: "native_abs", parameters: ["i32"], result: "i32" }');
    expect(result.code).toContain("NativeMath.Abs(-3)");
  });

  it("preserves FFI metadata on exported declarations", async () => {
    const source = await readParitySource("foreign-interface/exported-library.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('abs: { parameters: ["i32"], result: "i32" }');
  });

  it("emits ArrayBuffer-backed C ABI structs for JavaScript", async () => {
    const source = await readParitySource("foreign-interface/struct-layout.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("this.buffer = new ArrayBuffer(8)");
    expect(result.code).toContain("get x() { return this.__vexaView.getInt16(0, true); }");
    expect(result.code).toContain("set y(value) { this.__vexaView.setInt32(4, value, true); }");
  });

  it("preserves default values on FFI struct constructor fields", async () => {
    const source = await readParitySource("foreign-interface/constructor-defaults.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("constructor(x = 0, y = 0)");
  });

  it("uses class fields as zero-backed FFI views and permits explicit union overlays", async () => {
    const source = await readParitySource("foreign-interface/union-overlay.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain("constructor() { this.buffer = new ArrayBuffer(8); this.__vexaView = new DataView(this.buffer); }");
    expect(result.code).toContain("get type() { return this.__vexaView.getInt32(0, true); }");
    expect(result.code).toContain("get code() { return this.__vexaView.getInt16(0, true); }");
    expect(result.code).toContain("set value(value) { this.__vexaView.setInt32(4, value, true); }");
  });

  it("passes ArrayBuffer arguments to Deno FFI as byte views", async () => {
    const source = await readParitySource("foreign-interface/buffer-argument.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('fill: { parameters: ["buffer","i32","i64"], result: "pointer" }');
    expect(result.code).toContain("new Uint8Array(bytes)");
  });

  it("rejects misaligned and out-of-bounds FFI layouts", async () => {
    const source = await readParitySource("foreign-interface/invalid-layout.vx");
    expect(() => transpile(source)).toThrow("outside its 4-byte layout");
  });

  it("marks Promise-returning Deno FFI symbols as nonblocking", async () => {
    const source = await readParitySource("foreign-interface/nonblocking-library.vx");
    const result = transpile(source);

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('wait: { parameters: ["i32"], result: "void", nonblocking: true }');
    expect(result.code).toContain("return __vexa_library().symbols.wait(milliseconds);");
  });

  it("detects the JavaScript runtime and platform without a host adapter", () => {
    const result = transpile("console.log(vexaRuntime(), vexaPlatform())");
    expect(result.errors).toEqual([]);
    expect(result.code).toContain('typeof Deno !== "undefined" ? "deno"');
    expect(result.code).toContain("Deno.build.os");
  });

});
