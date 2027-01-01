import { readFile } from "node:fs/promises";

export interface Trial {
  seed: number;
  family: string;
  source: string;
  validity: "valid" | "invalid";
  // Only use the independent checker on programs with shared semantics.
  oracle?: string;
  expected?: number | string | boolean;
}

export async function loadCorpus() {
  const read = (file: string) => readFile(new URL("../../" + file, import.meta.url), "utf8");
  const collections = await read("samples/collections/main.vx");
  const cascade = await read("testFixtures/parity/transpilation/lowers-chain-expressions-to-statements-that-return-the-receiver.vx");
  const map = collections.split("\n")[0]?.match(/^console\.log\((.*)\)$/)?.[1];
  if (!map || !cascade.includes("..point = 7i")) throw Error("Mutation inputs changed");
  return { map, cascade };
}

// Mix the case number independently so a single seed is a full replay key.
function random(seed: number) {
  return (limit: number) => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * limit);
  };
}

const operations = {
  "+": (a: number, b: number) => a + b,
  "-": (a: number, b: number) => a - b,
  "*": (a: number, b: number) => a * b,
  "^": (a: number, b: number) => a ^ b,
  "&": (a: number, b: number) => a & b,
  "|": (a: number, b: number) => a | b,
  "<<": (a: number, b: number) => a << b,
  ">>": (a: number, b: number) => a >> b
};
type Operator = keyof typeof operations;
const operators = Object.keys(operations) as Operator[];
type Expr = number | "x" | { left: Expr; op: Operator; right: Expr } | { test: Expr; yes: Expr; no: Expr };

function tree(next: (n: number) => number, depth: number): Expr {
  if (depth === 0 || !next(5)) return next(3) ? next(64) : "x";
  const child = () => tree(next, depth - 1);
  if (!next(6)) return { test: child(), yes: child(), no: child() };
  return { op: operators[next(operators.length)]!, left: child(), right: child() };
}

export function evaluate(node: Expr, x: number): { int: boolean; value: number } {
  if (typeof node !== "object") return { int: false, value: node === "x" ? x : node };
  if ("op" in node) {
    const a = evaluate(node.left, x), b = evaluate(node.right, x);
    const int = a.int && b.int || !["+", "-", "*"].includes(node.op);
    const value = int && node.op === "*" ? Math.imul(a.value, b.value) : operations[node.op](a.value, b.value);
    return { int, value: int ? value | 0 : value };
  }
  const yes = evaluate(node.yes, x), no = evaluate(node.no, x);
  return { int: yes.int && no.int, value: evaluate(node.test, x).value < x ? yes.value : no.value };
}

function render(node: Expr): string {
  if (typeof node !== "object") return String(node);
  if ("op" in node) return "(" + render(node.left) + " " + node.op + " " + render(node.right) + ")";
  return "(" + render(node.test) + " < x ? " + render(node.yes) + " : " + render(node.no) + ")";
}

export function generate(seed: number, corpus: Awaited<ReturnType<typeof loadCorpus>>): Trial {
  const next = random(seed);
  const x = 1 + next(10000000);
  const expression = tree(next, 1 + next(4));
  const expr = render(expression);
  const { value } = evaluate(expression, x);
  const prefix = "const x: number = " + x + "\n";
  const valid = (family: string, source: string, expected: number | string | boolean, oracle?: string): Trial =>
    ({ seed, family, source, expected, validity: "valid", ...(oracle ? { oracle } : {}) });
  const invalid = (family: string, source: string, oracle?: string): Trial =>
    ({ seed, family, source, validity: "invalid", ...(oracle ? { oracle } : {}) });
  switch (next(14)) {
    case 0: {
      if (next(2)) {
        const input = corpus.map.replace("1,2,", x + ",2,");
        return valid("mutation", "val answer = " + input + '.join(",")',
          [x, 2, 3, 4, 5, 6].map(n => n * 2).filter(n => n % 3 === 0).join(","));
      }
      const source = corpus.cascade.replace("7i", x + "i").replace("console.log(badge.point)", "val answer = badge.point");
      return valid("mutation", source, x);
    }
    case 1: {
      const bad = ["const answer = (x + )", "val answer = [x, ", 'val answer = "oops', "val answer = x |> + 1"];
      return invalid("recovery", prefix + bad[next(bad.length)] + "\nval after = x");
    }
    case 2:
    case 3: {
      const source = prefix + (next(2) ? "const answer: string = " + expr : "const answer = missing" + next(200) + " + x");
      return invalid("invalid", source, source);
    }
    case 4: {
      const source = prefix + "function identity<T>(a: T): T { return a }\nconst answer = identity<number>(" + expr + ")";
      return valid("generic", source, value, source);
    }
    case 5:
      return valid("class", prefix + "class Box(val item: number)\nval answer = Box(" + expr + ").item", value);
    case 6:
      return valid("pipeline", prefix + "val answer = " + expr + " |> % + x |> % * 2", (value + x) * 2);
    case 7:
      return valid("extension", prefix + "fun number.twice(): number => this * 2\nval answer = (" + expr + ").twice()", value * 2);
    case 8: {
      const source = prefix + "function select(n: number | string): number { return typeof n === \"number\" ? n : x }\nconst answer = select(" + expr + ")";
      return valid("narrowing", source, value, source);
    }
    case 9:
      return valid("interpolation", prefix + 'val answer = `x=$x; y=${' + expr + '}`', "x=" + x + "; y=" + value);
    case 10: {
      const source = prefix + "type Pair<T> = { value: T }\nconst pair: Pair<number> = { value: " + expr + " }\nconst answer = pair.value";
      return valid("record", source, value, source);
    }
    default: {
      const compare = next(2) === 0;
      const source = prefix + "const answer = " + expr + (compare ? " < x" : "");
      return valid("scalar", source, compare ? value < x : value, source);
    }
  }
}
