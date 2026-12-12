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
  it("formats object and array destructuring declarations", () => {
    expect(formatSource("let{id,name:display,...rest}=source\nconst[first,,third=3,...tail]=values")).toBe(
      "let { id, name: display, ...rest } = source\nconst [first, , third = 3, ...tail] = values"
    );
  });

});

describe("format destructured parameters", () => {
  it("formats object and array parameter patterns", () => {
    expect(formatSource("function unpack({id,nested:{value=1},...meta},[first,,...tail]=values){return value}"))
      .toBe("function unpack({\n  id, nested: {\n    value = 1\n  }, ...meta\n}, [first, , ...tail] = values) {\n  return value\n}");
  });
});
