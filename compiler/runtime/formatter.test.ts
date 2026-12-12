import { assert, describe, expect, it, readdir, readFile } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { formatSource } from "./formatter";

const fixtures = new URL("../../testFixtures/parity/formatter/", import.meta.url);

describe("shared formatter fixtures", async () => {
  for (const file of (await readdir(fixtures)).sort()) {
    if (!file.endsWith(".input")) continue;
    const name = file.slice(0, -".input".length);
    it(name, async () => {
      const [input, expected] = await Promise.all([
        readFile(new URL(file, fixtures), "utf8"),
        readFile(new URL(name + ".expected", fixtures), "utf8"),
      ]);
      assert.equal(formatSource(input), expected);
    });
  }
});

describe("formatSource", () => {

  it("uses const for omitted primary-constructor declaration kinds", () => {
    expect(formatSource("class Point(x:number,y:number)")).toBe(
      "class Point(const x: number, const y: number)"
    );
  });

  it("formats ambient namespace declarations and their parsed members", () => {
    expect(formatSource("declare namespace Tools{export const version:string;}")).toBe(
      "declare namespace Tools {\n  export const version: string;\n}"
    );
  });

  it("formats function and method shorthand bodies with =>", () => {
    expect(formatSource("class Point{operator*(other:Point):Point=>Point(x*other.x,y*other.y)}"))
      .toBe("class Point {\n  operator*(other: Point): Point => Point(x * other.x, y * other.y)\n}");
  });

  it("formats compound accessor blocks with nested accessor indentation", () => {
    expect(formatSource("class Demo{\nvar _x=0.0\nvar x{get{return _x}set{console.log(_x, \"->\", newValue)\n_x=newValue}}}"))
      .toBe(dedent`
        class Demo {
          var _x = 0.0
          var x {
            get {
              return _x
            }
            set {
              console.log(_x, \"->\", newValue)
              _x = newValue
            }
          }
        }
      `.trimEnd());
  });

  it("formats annotations applied to class members on their own line", () => {
    expect(
      formatSource("class Test extends Behaviour {\n@Range(0.1, 10.0)\nvar scale: number\n@Deprecated\nfun init(){}\n}")
    ).toBe(dedent`
      class Test extends Behaviour {
        @Range(0.1, 10.0)
        var scale: number
        @Deprecated
        fun init() {
        }
      }
    `.trimEnd()
    );
  });

  it("formats program statements with canonical spacing", () => {
    expect(formatSource("let a=1\na+=2\nwhile(a<10)a+=1"))
      .toBe("let a = 1\na += 2\nwhile (a < 10)a += 1");
  });

  it("formats primary-constructor base arguments", () => {
    expect(formatSource("class Test(a:int,val b:string):Demo(a){}"))
      .toBe("class Test(const a: int, val b: string) extends Demo(a) {\n}");
  });

  it("formats unchecked vars and class init blocks", () => {
    expect(formatSource("class Demo{var! value:int\ninit{value=1\nconsole.log(value)}}"))
      .toBe("class Demo {\n  var! value: int\n  init {\n    value = 1\n    console.log(value)\n  }\n}");
  });

  it("keeps generic angle brackets tight while preserving comparison spacing", () => {
    expect(formatSource("let value:Promise<Response>=load()"))
      .toBe("let value: Promise<Response> = load()");
    expect(formatSource("let nested:Outer<inner.Value<Item>>=source"))
      .toBe("let nested: Outer<inner.Value<Item>> = source");
  });

  it("formats control-flow expressions", () => {
    expect(formatSource("val value=items[key]||throw Error(\"Not found\")"))
      .toBe("val value = items[key] || throw Error(\"Not found\")");
    expect(formatSource("val value=if(ok) 1 else return 0"))
      .toBe("val value = if (ok) 1 else return 0");
    expect(formatSource("while(ok){ready||continue outer;valid||break}"))
      .toBe("while (ok) {\n  ready || continue outer;\n  valid || break\n}");
  });

  it("formats new expression variants", () => {
    expect(formatSource("new Stack<number> ()"))
      .toBe("new Stack<number>()");
  });
  it("formats object and array destructuring declarations", () => {
    expect(formatSource("let{id,name:display,...rest}=source\nconst[first,,third=3,...tail]=values")).toBe(
      "let { id, name: display, ...rest } = source\nconst [first, , third = 3, ...tail] = values"
    );
  });

});


describe("format enum declarations", () => {
});

describe("format destructured parameters", () => {
  it("formats object and array parameter patterns", () => {
    expect(formatSource("function unpack({id,nested:{value=1},...meta},[first,,...tail]=values){return value}"))
      .toBe("function unpack({\n  id, nested: {\n    value = 1\n  }, ...meta\n}, [first, , ...tail] = values) {\n  return value\n}");
  });
});

describe("format brace lambdas", () => {
  it("keeps the parameter header on the same line as the opening brace and breaks after '->'", () => {
    expect(
      formatSource(dedent`
        fun delay(time: TimeSpan) => new Promise { resolve, reject ->
          setTimeout(resolve, time.ms)
        }
      `.trimEnd())
    ).toBe(dedent`
      fun delay(time: TimeSpan) => new Promise { resolve, reject ->
        setTimeout(resolve, time.ms)
      }
    `.trimEnd());
  });

  it("treats '->' as a single token and surrounds it with spaces", () => {
    expect(formatSource("list.map{it->it*2}")).toBe(
      "list.map { it ->\n  it * 2\n}"
    );
  });

  it("keeps a single-parameter lambda header inline", () => {
    expect(formatSource("foo(a, b) { x, y -> x + y }")).toBe(
      "foo(a, b) { x, y ->\n  x + y\n}"
    );
  });

  it("keeps sync and async modifiers before tail lambdas", () => {
    expect(formatSource('variable.test("demo")sync{run(it)}')).toBe(
      'variable.test("demo") sync {\n  run(it)\n}'
    );
    expect(formatSource('variable.test("demo")async{await run(it)}')).toBe(
      'variable.test("demo") async {\n  await run(it)\n}'
    );
    expect(formatSource('variable.test("demo",sync{run(it)})')).toBe(
      'variable.test("demo") sync {\n  run(it)\n}'
    );
    expect(formatSource('variable.test("demo",async{await run(it)})')).toBe(
      'variable.test("demo") async {\n  await run(it)\n}'
    );
  });
});

describe("format embedded XML / JSX", () => {
  it("preserves a JSX element while normalizing surrounding code", () => {
    expect(formatSource('val   a=<div class="x" id={y}>hi {name}</div>')).toBe(
      'val a = <div class="x" id={y}>hi {name}</div>'
    );
  });

  it("preserves nested and component elements", () => {
    expect(formatSource("val b   =   <Foo.Bar a={1}><Baz/></Foo.Bar>")).toBe(
      "val b = <Foo.Bar a={1}><Baz/></Foo.Bar>"
    );
  });

  it("preserves JSX returned from a function body", () => {
    expect(formatSource("fun render(){\nreturn <ul>{items}</ul>\n}")).toBe(
      "fun render() {\n  return <ul>{items}</ul>\n}"
    );
  });
});
