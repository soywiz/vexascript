import { describe, expect, it } from "../test/expect";
import { Identifier, IntLiteral, Node, NodeKind, nodeKindName, ObjectProperty, ReturnStatement } from "../ast/ast";
import { walkAst } from "../ast/traversal";
import { parseProgram } from "./parser";
import { tokenizeReader } from "./tokenizer";

describe("parseProgram", () => {
    it("parses every VexaScript function declaration spelling", () => {
        const program = parseProgram(tokenizeReader(`
            fun legacy() {}
            fn short() {}
            func canonical() {}
            function typescriptStyle() {}
            class Demo {
                fn shortMethod() {}
                func canonicalMethod() {}
            }
            interface Contract {
                fn shortMethod(): void
                func canonicalMethod(): void
            }
        `));

        expect(program.body.slice(0, 4).map((statement: any) => statement.declarationKind)).toEqual([
            "fun",
            "fn",
            "func",
            "function"
        ]);
        expect((program.body[4] as any).members.map((member: any) => member.declarationKind)).toEqual(["fn", "func"]);
        expect((program.body[5] as any).members.map((member: any) => member.declarationKind)).toEqual(["fn", "func"]);
    });

    it("uses typed positional node constructors with class-owned discriminators", () => {
        const key = new Identifier("answer");
        const value = new IntLiteral(42);
        const property = new ObjectProperty(key, value);

        expect(property.kind).toBe(NodeKind.ObjectProperty);
        expect(typeof property.kind).toBe("number");
        expect(property.key).toBe(key);
        expect(property.value).toBe(value);
        const returned = new ReturnStatement();
        expect(returned.kind).toBe(NodeKind.ReturnStatement);
        expect(returned).toHaveProperty("firstToken", undefined);
        expect(returned).toHaveProperty("lastToken", undefined);
    });

    it("constructs every parsed AST value as a nominal node", () => {
        const program = parseProgram(tokenizeReader(`
            @JsName("run")
            fun demo(items: int[]) {
                for (val item in items) {
                    if (item > 1) console.log({ item, doubled: item * 2 })
                }
            }
            class Box(val value: int) { fun get() => value }
            demo([1, 2, 3])
        `));

        walkAst(program, node => {
            expect(node instanceof Node, `Expected ${nodeKindName(node.kind)} to inherit from Node`).toBe(true);
        });
    });
});
