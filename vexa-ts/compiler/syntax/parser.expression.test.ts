import { CallExpression, NodeKind } from "compiler/syntax/ast";
import { describe, expect, it } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { ParseError, parseExpression, parseFile } from "./parser";
import { tokenizeReader } from "../lexer/tokenizer";
import { parseSource } from "compiler/parse";

describe("parseExpression", () => {
    it("keeps nested type closers intact when reusing the token buffer", () => {
        const reader = tokenizeReader("val x: A<B<C>> = make<A<B<C>>>(value)\nval y = x >> 2");
        const tokens = reader.items.slice();
        const first = parseFile(reader);
        expect(reader.items).toEqual(tokens);
        reader.offset = 0;
        expect(parseFile(reader)).toEqual(first);
    });

    it("ends an inner type argument at its own closing angle", () => {
        const reader = tokenizeReader("wrap<A<B<C>>>(value)");
        const call = parseExpression(reader);
        if (!(call instanceof CallExpression)) throw new Error("Expected a generic call");
        expect(call.typeArguments?.[0]?.lastToken?.range.end.offset).toBe("wrap<A<B<C>>".length);
    });

    it("binds the pipeline after logical operators and before the next stage", () => {
        expect(parseExpression(tokenizeReader("a || b |> % % 4 |> % + 1"))).toMatchObject({
            kind: NodeKind.BinaryExpression, operator: "|>",
            left: {
                operator: "|>",
                left: { operator: "||" },
                right: { operator: "%", left: { name: "%" } }
            },
            right: { operator: "+", left: { name: "%" } }
        });
    });

    it("parses control-flow forms as expressions in VexaScript", () => {
        expect(parseExpression(tokenizeReader("value || throw Error(\"Not found\")"))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "||",
            right: {
                kind: NodeKind.ThrowStatement,
                expression: { kind: NodeKind.CallExpression }
            }
        });
        expect(parseExpression(tokenizeReader("ready && return result"))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "&&",
            right: {
                kind: NodeKind.ReturnStatement,
                expression: { kind: NodeKind.Identifier, name: "result" }
            }
        });
        expect(parseExpression(tokenizeReader("if (ready) value else throw Error()"))).toMatchObject({
            kind: NodeKind.IfStatement,
            condition: { kind: NodeKind.Identifier, name: "ready" },
            thenBranch: {
                kind: NodeKind.ExprStatement,
                expression: { kind: NodeKind.Identifier, name: "value" }
            },
            elseBranch: { kind: NodeKind.ThrowStatement }
        });
        expect(parseExpression(tokenizeReader("continue outer"))).toMatchObject({
            kind: NodeKind.ContinueStatement,
            label: { kind: NodeKind.Identifier, name: "outer" }
        });
        expect(parseExpression(tokenizeReader("break"))).toMatchObject({
            kind: NodeKind.BreakStatement
        });
    });

    it("parses match arms as a lowered if-expression chain", () => {
        const expression = parseExpression(tokenizeReader(dedent`
            match {
                when value == 1: "one"
                value == 2 -> {
                    val label = "two"
                    label
                }
                default -> "other"
            }
        `));

        expect(expression).toMatchObject({
            kind: NodeKind.IfStatement,
            condition: {
                kind: NodeKind.BinaryExpression,
                operator: "=="
            },
            thenBranch: {
                kind: NodeKind.ExprStatement,
                expression: { kind: NodeKind.StringLiteral, value: "one" }
            },
            elseBranch: {
                kind: NodeKind.IfStatement,
                thenBranch: {
                    kind: NodeKind.BlockStatement,
                    body: [
                        { kind: NodeKind.VarStatement },
                        { kind: NodeKind.ExprStatement, expression: { kind: NodeKind.Identifier, name: "label" } }
                    ]
                },
                elseBranch: {
                    kind: NodeKind.ExprStatement,
                    expression: { kind: NodeKind.StringLiteral, value: "other" }
                }
            }
        });
    });

    it("parses structural is patterns as binary-expression operands", () => {
        expect(parseExpression(tokenizeReader(`event is { payload: { kind: "data" }, values }`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            left: { kind: NodeKind.Identifier, name: "event" },
            right: {
                kind: NodeKind.ObjectLiteral,
                properties: [
                    {
                        kind: NodeKind.ObjectProperty,
                        value: {
                            kind: NodeKind.ObjectLiteral,
                            properties: [{ kind: NodeKind.ObjectProperty }]
                        }
                    },
                    { kind: NodeKind.ObjectProperty, shorthand: true }
                ]
            }
        });
        expect(parseExpression(tokenizeReader(`value is ["ok", 1]`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            right: { kind: NodeKind.ArrayLiteral }
        });
        expect(parseExpression(tokenizeReader(`value is ({ kind: "ok" } and { payload })`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            right: {
                kind: NodeKind.BinaryExpression,
                operator: "&&",
                matcherCombinator: true,
                left: { kind: NodeKind.ObjectLiteral },
                right: { kind: NodeKind.ObjectLiteral }
            }
        });
        expect(parseExpression(tokenizeReader(`value is ("ok" or "ready")`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            right: { kind: NodeKind.BinaryExpression, operator: "||", matcherCombinator: true }
        });
        expect(parseExpression(tokenizeReader(`value is (>= 10 and < 20)`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            right: {
                kind: NodeKind.BinaryExpression,
                operator: "&&",
                matcherCombinator: true,
                left: { kind: NodeKind.BinaryExpression, operator: ">=", matcherRelational: true },
                right: { kind: NodeKind.BinaryExpression, operator: "<", matcherRelational: true }
            }
        });
        expect(parseExpression(tokenizeReader(`value is /^ready$/i`))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            operator: "is",
            right: { kind: NodeKind.RegExpLiteral, pattern: "^ready$", flags: "i" }
        });
    });

    it("lowers subject match patterns through a single-evaluation arrow call", () => {
        expect(parseExpression(tokenizeReader(dedent`
            match (read()) {
                >= 10 and < 20 -> "range"
                else -> "other"
            }
        `))).toMatchObject({
            kind: NodeKind.CallExpression,
            matchSubjectLowering: true,
            args: [{ kind: NodeKind.CallExpression }],
            callee: {
                kind: NodeKind.ArrowFunctionExpression,
                parameters: [{ name: { name: "__vexa_match_subject" } }],
                body: {
                    kind: NodeKind.IfStatement,
                    condition: {
                        kind: NodeKind.BinaryExpression,
                        operator: "is",
                        right: { kind: NodeKind.BinaryExpression, matcherCombinator: true }
                    }
                }
            }
        });
    });

    it("requires when for colon arms and omits it for arrow arms", () => {
        expect(parseExpression(tokenizeReader(dedent`
            match (value) {
                when { kind: "ok" }: value.payload
                { kind: "error" } -> value.message
                default: "pending"
            }
        `))).toMatchObject({
            kind: NodeKind.IfStatement,
            matchSyntax: {
                arms: [
                    { delimiter: ":", explicitWhen: true },
                    { delimiter: "->", explicitWhen: false },
                    { delimiter: ":", defaultKeyword: "default" }
                ]
            }
        });

        expect(() => parseExpression(tokenizeReader('match { when ready -> "yes" else -> "no" }')))
            .toThrow("Match arms using '->' must omit 'when'");
        expect(() => parseExpression(tokenizeReader('match { ready: "yes" else: "no" }')))
            .toThrow("Match arms using ':' require 'when'");
    });

    it("parses a standalone array rest wildcard only in matcher patterns", () => {
        expect(parseExpression(tokenizeReader('value is ["ok", ..., 500]'))).toMatchObject({
            kind: NodeKind.BinaryExpression,
            right: {
                kind: NodeKind.ArrayLiteral,
                elements: [
                    { kind: NodeKind.StringLiteral },
                    { kind: NodeKind.SpreadExpression, matcherWildcard: true },
                    { kind: NodeKind.IntLiteral }
                ]
            }
        });
        expect(() => parseExpression(tokenizeReader('value is [1, ..., ...]')))
            .toThrow("Array matcher patterns may contain only one '...' wildcard");
    });

    it("parses consecutive regular-expression subject arms with both delimiters", () => {
        expect(() => parseExpression(tokenizeReader(dedent`
            match (value) {
                /^ready-/i -> "ready"
                /^pending-/ -> "pending"
                when /^error-/: "error"
                else -> "other"
            }
        `))).not.toThrow();
    });

    it("separates a relational subject arm after a regular-expression arm", () => {
        const expression = parseExpression(tokenizeReader(dedent`
            match (value) {
              /^user-[0-9]+$/i -> "regexp"
              >= 10 and < 20 -> "range"
              else -> "other"
            }
        `));

        expect(expression?.matchSyntax?.arms).toMatchObject([
            { condition: { kind: NodeKind.RegExpLiteral } },
            {
                condition: {
                    kind: NodeKind.BinaryExpression,
                    operator: "&&",
                    matcherCombinator: true
                }
            },
            { defaultKeyword: "else" }
        ]);
    });

    it("parses primitive type patterns and typed bindings in subject arrays", () => {
        expect(() => parseExpression(tokenizeReader(dedent`
            match (["test", 2, 3]) {
                [string, val b: number, 3] -> b
                [1, val value, ...] -> value
                else -> undefined
            }
        `))).not.toThrow();
    });

    it("keeps control-flow forms statement-only in TypeScript parser mode", () => {
        expect(parseExpression(tokenizeReader("throw Error()"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.Identifier,
            name: "throw"
        });
    });

    it("builds an AST for bigint and long literals", () => {
        expect(parseExpression(tokenizeReader("10n"))).toEqual(
            { kind: NodeKind.BigIntLiteral, value: 10n }
        );
        expect(parseExpression(tokenizeReader("20L"))).toEqual(
            { kind: NodeKind.LongLiteral, value: 20n }
        );
    });

    it("parses anonymous interface call signatures in TypeScript declarations", () => {
        const ast = parseFile(
            tokenizeReader("interface BigIntConstructor {\n  (value: bigint | boolean | number | string): bigint;\n}"),
            { language: "typescript" }
        );

        expect(ast.body[0]).toMatchObject({
            kind: NodeKind.InterfaceStatement,
            name: { name: "BigIntConstructor" },
            members: [
                {
                    kind: NodeKind.InterfaceMethodMember,
                    name: { name: "call" },
                    parameters: [
                        {
                            name: { kind: NodeKind.Identifier, name: "value" },
                            typeAnnotation: { name: "bigint | boolean | number | string" }
                        }
                    ],
                    returnType: { name: "bigint" }
                }
            ]
        });
    });

    it("parses generic anonymous interface call signatures in TypeScript declarations", () => {
        const ast = parseFile(
            tokenizeReader("interface Renderer {\n  <P>(element: ReactElement<P>, container: Container | null): P | void;\n}"),
            { language: "typescript" }
        );

        expect(ast.body[0]).toMatchObject({
            kind: NodeKind.InterfaceStatement,
            name: { name: "Renderer" },
            members: [
                {
                    kind: NodeKind.InterfaceMethodMember,
                    name: { name: "call" },
                    typeParameters: [
                        {
                            kind: NodeKind.TypeParameter,
                            name: { kind: NodeKind.Identifier, name: "P" }
                        }
                    ],
                    parameters: [
                        {
                            name: { kind: NodeKind.Identifier, name: "element" },
                            typeAnnotation: { name: "ReactElement<P>" }
                        },
                        {
                            name: { kind: NodeKind.Identifier, name: "container" },
                            typeAnnotation: { name: "Container | null" }
                        }
                    ],
                    returnType: { kind: NodeKind.Identifier, name: "P | void" }
                }
            ]
        });
    });

    it("parses constrained generic call signatures in object type declarations", () => {
        const parsed = parseSource(dedent`
            export declare const filterMap: {
                <Eff extends Effect<any, any, any>, B>(pf: (a: Effect.Success<Eff>) => Option.Option<B>): (elements: Iterable<Eff>) => Effect<Array<B>, Effect.Error<Eff>, Effect.Context<Eff>>;
                <Eff extends Effect<any, any, any>, B>(elements: Iterable<Eff>, pf: (a: Effect.Success<Eff>) => Option.Option<B>): Effect<Array<B>, Effect.Error<Eff>, Effect.Context<Eff>>;
            };
            export declare const after: string;
        `, { language: "typescript" });

        expect(parsed.parserIssues).toEqual([]);
        expect(parsed.ast?.body.length).toBe(2);
    });

    it("parses non-generic call signatures in object type aliases", () => {
        const parsed = parseSource(dedent`
            export type Callable<T> = {
                (): T;
                <K extends keyof T>(name: K): T[K];
            };
            export declare const after: string;
        `, { language: "typescript" });

        expect(parsed.parserIssues).toEqual([]);
        expect(parsed.ast?.body.length).toBe(2);
        expect(parsed.ast?.body[0]).toMatchObject({
            kind: NodeKind.ExportStatement,
            declaration: {
                kind: NodeKind.TypeAliasStatement,
                name: { name: "Callable" }
            }
        });
    });

    it("builds an AST for numeric separators and non-decimal literals", () => {
        expect(parseExpression(tokenizeReader("1_000"))).toEqual(
            { kind: NodeKind.IntLiteral, value: 1000 }
        );
        expect(parseExpression(tokenizeReader("0xff"))).toEqual(
            { kind: NodeKind.IntLiteral, value: 255 }
        );
        expect(parseExpression(tokenizeReader("0b1010"))).toEqual(
            { kind: NodeKind.IntLiteral, value: 10 }
        );
        expect(parseExpression(tokenizeReader("0o755"))).toEqual(
            { kind: NodeKind.IntLiteral, value: 493 }
        );
        expect(parseExpression(tokenizeReader("0xfn"))).toEqual(
            { kind: NodeKind.BigIntLiteral, value: 15n }
        );
        expect(parseExpression(tokenizeReader("4_294_967_297i"))).toEqual(
            { kind: NodeKind.IntLiteral, value: 1, explicitInt: true }
        );
    });

    it("rejects the VexaScript int suffix in TypeScript mode", () => {
        expect(() => parseExpression(
            tokenizeReader("10i", { language: "typescript" }),
            { language: "typescript" }
        )).toThrow("The 'i' integer suffix is only available in VexaScript");
    });

    it("parses named class expressions", () => {
        expect(parseExpression(tokenizeReader("class Widget extends Base {}"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.ClassExpression,
            name: { kind: NodeKind.Identifier, name: "Widget" },
            extendsType: { kind: NodeKind.Identifier, name: "Base" },
            members: []
        });
    });

    it("parses async single-parameter arrow functions without parentheses", () => {
        expect(parseExpression(tokenizeReader("async f => f + 1"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.ArrowFunctionExpression,
            async: true,
            parameters: [
                {
                    kind: NodeKind.FunctionParameter,
                    name: { kind: NodeKind.Identifier, name: "f" }
                }
            ],
            body: {
                kind: NodeKind.BinaryExpression,
                operator: "+"
            }
        });
    });

    it("parses computed class fields in class expressions", () => {
        expect(parseExpression(tokenizeReader("class Browser { [PropertySymbol.exceptionObserver] = null; }"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.ClassExpression,
            members: [
                {
                    kind: NodeKind.ClassFieldMember,
                    computed: true,
                    computedKey: {
                        kind: NodeKind.MemberExpression
                    },
                    initializer: { kind: NodeKind.NullLiteral }
                }
            ]
        });
    });

    it("parses new.target member access chains", () => {
        expect(parseExpression(tokenizeReader("new.target.prototype"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.NewExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                property: { kind: NodeKind.Identifier, name: "prototype" },
                object: {
                    kind: NodeKind.MemberExpression,
                    property: { kind: NodeKind.Identifier, name: "target" },
                    object: { kind: NodeKind.Identifier, name: "new" }
                }
            }
        });
    });

    it("parses anonymous export default function and class expressions in TypeScript mode", () => {
        const functionAst = parseFile(tokenizeReader("export default function () { return 7; }"), { language: "typescript" });
        expect(functionAst.body[0]).toMatchObject({
            kind: NodeKind.ExportStatement,
            isDefault: true,
            declaration: {
                kind: NodeKind.ExprStatement,
                expression: {
                    kind: NodeKind.FunctionExpression,
                    body: {
                        kind: NodeKind.BlockStatement
                    }
                }
            }
        });

        const classAst = parseFile(tokenizeReader("export default class extends Base {}"), { language: "typescript" });
        expect(classAst.body[0]).toMatchObject({
            kind: NodeKind.ExportStatement,
            isDefault: true,
            declaration: {
                kind: NodeKind.ExprStatement,
                expression: {
                    kind: NodeKind.ClassExpression,
                    extendsType: { kind: NodeKind.Identifier, name: "Base" },
                    members: []
                }
            }
        });
    });

    it("rejects hash-prefixed literals that do not contain exactly one code point", () => {
        const multiCharacter = parseSource("val text = #'aaa'");
        const empty = parseSource("val text = #\"\"");

        expect(multiCharacter.parserIssues.map((issue) => issue.message)).toContain(
            "Character literals must contain exactly one Unicode code point; remove # for strings"
        );
        expect(empty.parserIssues.map((issue) => issue.message)).toContain(
            "Character literals must contain exactly one Unicode code point; remove # for strings"
        );
    });

    it("accepts character literals as match patterns", () => {
        const result = parseSource(`match (str.codePointAt(0)) {
            #'\\n' -> "newline"
            else -> "other"
        }`);

        expect(result.parserIssues).toEqual([]);
    });

    it("does not accept character literals where module strings are required", () => {
        const result = parseSource("import value from #'package'");

        expect(result.parserIssues.map((issue) => issue.message)).toContain(
            "Expected string literal module path in import statement"
        );
    });

    it("keeps single-quoted literals as strings in TypeScript mode", () => {
        expect(parseExpression(tokenizeReader("'abc'", { language: "typescript" }), { language: "typescript" })).toEqual(
            { kind: NodeKind.StringLiteral, value: "abc" }
        );
    });

    it("builds an AST for empty template interpolation via a missing-expression placeholder", () => {
        expect(parseExpression(tokenizeReader("`${}`"))).toEqual({
            kind: NodeKind.BinaryExpression,
            operator: "+",
            left: {
                kind: NodeKind.BinaryExpression,
                operator: "+",
                left: { kind: NodeKind.StringLiteral, value: "" },
                right: { kind: NodeKind.MissingExpression }
            },
            right: { kind: NodeKind.StringLiteral, value: "" }
        });
    });


    it("builds an AST for comma expressions at the lowest precedence", () => {
        expect(parseExpression(tokenizeReader("a = 1, b + 2, c"))).toEqual({
            kind: NodeKind.CommaExpression,
            expressions: [
                {
                    kind: NodeKind.AssignmentExpression,
                    operator: "=",
                    left: { kind: NodeKind.Identifier, name: "a" },
                    right: { kind: NodeKind.IntLiteral, value: 1 }
                },
                {
                    kind: NodeKind.BinaryExpression,
                    operator: "+",
                    left: { kind: NodeKind.Identifier, name: "b" },
                    right: { kind: NodeKind.IntLiteral, value: 2 }
                },
                { kind: NodeKind.Identifier, name: "c" }
            ]
        });
    });

    it("keeps parsing call argument lists with empty slots between commas", () => {
        expect(parseExpression(tokenizeReader("fn(a,,b)"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: { kind: NodeKind.Identifier, name: "fn" },
            args: [
                { kind: NodeKind.Identifier, name: "a" },
                { kind: NodeKind.MissingExpression },
                { kind: NodeKind.Identifier, name: "b" }
            ]
        });
    });

    it("parses annotation declarations with parameter properties", () => {
        const program = parseFile(tokenizeReader("annotation JsName(val name: string)"));

        expect(program.body[0]).toMatchObject({
            kind: NodeKind.AnnotationStatement,
            name: { kind: NodeKind.Identifier, name: "JsName" },
            parameters: [
                {
                    kind: NodeKind.FunctionParameter,
                    accessModifier: "public",
                    isReadonly: true,
                    name: { kind: NodeKind.Identifier, name: "name" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "string" }
                }
            ]
        });
    });

    it("parses zero-argument annotations without parentheses in declarations and uses", () => {
        const program = parseFile(tokenizeReader(dedent`
            annotation DemoAnnotation
            @DemoAnnotation
            fun demo() {}
        `));

        expect(program.body[0]).toMatchObject({
            kind: NodeKind.AnnotationStatement,
            name: { kind: NodeKind.Identifier, name: "DemoAnnotation" },
            parameters: []
        });
        expect(program.body[1]).toMatchObject({
            kind: NodeKind.FunctionStatement,
            name: { kind: NodeKind.Identifier, name: "demo" },
            annotations: [
                {
                    kind: NodeKind.AnnotationApplication,
                    name: { kind: NodeKind.Identifier, name: "DemoAnnotation" },
                    args: []
                }
            ]
        });
    });

    it("parses '@' annotations and attaches them to declarations", () => {
        const program = parseFile(tokenizeReader(dedent`
            @JsName("rgba")
            fun color() {}
        `));

        expect(program.body[0]).toMatchObject({
            kind: NodeKind.FunctionStatement,
            name: { kind: NodeKind.Identifier, name: "color" },
            jsName: "rgba",
            annotations: [
                {
                    kind: NodeKind.AnnotationApplication,
                    name: { kind: NodeKind.Identifier, name: "JsName" },
                    args: [{ kind: NodeKind.StringLiteral, value: "rgba" }]
                }
            ]
        });
    });

    it("builds an AST for optional call, optional element access, spread expressions, and rest parameters", () => {
        expect(parseExpression(tokenizeReader("fn?.(...args)"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: { kind: NodeKind.Identifier, name: "fn" },
            args: [
                {
                    kind: NodeKind.SpreadExpression,
                    argument: { kind: NodeKind.Identifier, name: "args" }
                }
            ],
            optional: true
        });
        expect(parseExpression(tokenizeReader("obj?.[key]"))).toEqual({
            kind: NodeKind.MemberExpression,
            object: { kind: NodeKind.Identifier, name: "obj" },
            property: { kind: NodeKind.Identifier, name: "key" },
            computed: true,
            optional: true
        });

        const program = parseFile(tokenizeReader("fun collect(first: int, ...rest: int[]) { return rest }"));
        expect(program.body[0]).toMatchObject({
            kind: NodeKind.FunctionStatement,
            parameters: [
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "first" } },
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "rest" }, rest: true }
            ]
        });
    });

    it("builds an AST for TypeScript angle-bracket assertions", () => {
        expect(parseExpression(tokenizeReader("<string>value"), { language: "typescript" })).toEqual({
            kind: NodeKind.AsExpression,
            expression: { kind: NodeKind.Identifier, name: "value" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "string" }
        });
        expect(parseExpression(tokenizeReader("<string[]>value"), { language: "typescript" })).toEqual({
            kind: NodeKind.AsExpression,
            expression: { kind: NodeKind.Identifier, name: "value" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "string[]" }
        });
    });

    it("mixes array comprehensions with values and spreads", () => {
        const expression = parseExpression(tokenizeReader(
            "[1, for (n in 0 ... 2) n, ...items, for (n in 0 ... 2) n * 2, 0]"
        ));

        expect(expression).toMatchObject({
            kind: NodeKind.ArrayLiteral,
            elements: [
                { kind: NodeKind.IntLiteral, value: 1 },
                {
                    kind: NodeKind.SpreadExpression,
                    comprehensionElement: true,
                    argument: {
                        kind: NodeKind.ArrayComprehension,
                        iterationKind: "in",
                        iterator: { kind: NodeKind.Identifier, name: "n" },
                        body: { kind: NodeKind.Identifier, name: "n" }
                    }
                },
                {
                    kind: NodeKind.SpreadExpression,
                    argument: { kind: NodeKind.Identifier, name: "items" }
                },
                {
                    kind: NodeKind.SpreadExpression,
                    comprehensionElement: true,
                    argument: {
                        kind: NodeKind.ArrayComprehension,
                        body: {
                            kind: NodeKind.BinaryExpression,
                            operator: "*"
                        }
                    }
                },
                { kind: NodeKind.IntLiteral, value: 0 }
            ]
        });
    });

    it("builds an AST for object method literals", () => {
        const expr = parseExpression(tokenizeReader("{add(a: number, b: number): number { return a + b }, [name]() { return 1 }}"));
        expect(expr).toMatchObject({
            kind: NodeKind.ObjectLiteral,
            properties: [
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.Identifier, name: "add" },
                    method: true,
                    value: {
                        kind: NodeKind.FunctionExpression,
                        name: { kind: NodeKind.Identifier, name: "add" },
                        parameters: [
                            { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "a" }, typeAnnotation: { kind: NodeKind.Identifier, name: "number" } },
                            { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "b" }, typeAnnotation: { kind: NodeKind.Identifier, name: "number" } }
                        ],
                        returnType: { kind: NodeKind.Identifier, name: "number" }
                    }
                },
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.Identifier, name: "name" },
                    computed: true,
                    method: true,
                    value: { kind: NodeKind.FunctionExpression }
                }
            ]
        });
    });

    it("builds an AST for object accessors and generic methods", () => {
        const expr = parseExpression(
            tokenizeReader("{ get value() { return current }, set value(next: number) { current = next }, async load() { return current }, spyOn<T>(obj: T) { return obj } }", { jsx: false }),
            { language: "typescript" }
        );
        expect(expr).toMatchObject({
            kind: NodeKind.ObjectLiteral,
            properties: [
                { kind: NodeKind.ObjectProperty, method: true },
                { kind: NodeKind.ObjectProperty, method: true },
                {
                    kind: NodeKind.ObjectProperty,
                    method: true,
                    value: { kind: NodeKind.FunctionExpression, async: true }
                },
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.Identifier, name: "spyOn" },
                    method: true,
                    value: {
                        kind: NodeKind.FunctionExpression,
                        parameters: [{ kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "obj" } }]
                    }
                }
            ]
        });
    });

    it("builds an AST for shorthand, spread, computed, and trailing-comma object literals", () => {
        expect(parseExpression(tokenizeReader('{a, ...base, [key]: value, "display name": name, 1: one,}'))).toEqual({
            kind: NodeKind.ObjectLiteral,
            trailingComma: true,
            properties: [
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.Identifier, name: "a" },
                    value: { kind: NodeKind.Identifier, name: "a" },
                    shorthand: true
                },
                {
                    kind: NodeKind.ObjectSpreadProperty,
                    argument: { kind: NodeKind.Identifier, name: "base" }
                },
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.Identifier, name: "key" },
                    value: { kind: NodeKind.Identifier, name: "value" },
                    computed: true
                },
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.StringLiteral, value: "display name" },
                    value: { kind: NodeKind.Identifier, name: "name" }
                },
                {
                    kind: NodeKind.ObjectProperty,
                    key: { kind: NodeKind.IntLiteral, value: 1 },
                    value: { kind: NodeKind.Identifier, name: "one" }
                }
            ]
        });
    });

    it("parses private member access", () => {
        expect(parseExpression(tokenizeReader("this.#value"), { language: "typescript" })).toEqual({
            kind: NodeKind.MemberExpression,
            object: { kind: NodeKind.Identifier, name: "this" },
            property: { kind: NodeKind.Identifier, name: "#value" },
            computed: false
        });
    });

    it("parses optional receiver blocks", () => {
        expect(parseExpression(tokenizeReader('canvas.getContext("2d")?. { fillStyle = "#f4f8fc" }'))).toMatchObject({
            kind: NodeKind.CallExpression,
            optional: true,
            receiverBlockShorthand: true,
            callee: { kind: NodeKind.CallExpression },
            args: [{ kind: NodeKind.ArrowFunctionExpression, body: { kind: NodeKind.AssignmentExpression } }]
        });
    });

    it("parses arrow functions with an explicit return type", () => {
        expect(parseExpression(tokenizeReader("(node: Node): void => node", { jsx: false }), { language: "typescript" })).toEqual({
            kind: NodeKind.ArrowFunctionExpression,
            parameters: [
                {
                    kind: NodeKind.FunctionParameter,
                    name: { kind: NodeKind.Identifier, name: "node" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "Node" }
                }
            ],
            returnType: { kind: NodeKind.Identifier, name: "void" },
            body: { kind: NodeKind.Identifier, name: "node" }
        });
    });

    it("builds an AST for Kotlin/Swift-style tail lambdas", () => {
        expect(parseExpression(tokenizeReader("[1,2,3,4].map { it }"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.ArrayLiteral,
                    elements: [
                        { kind: NodeKind.IntLiteral, value: 1 },
                        { kind: NodeKind.IntLiteral, value: 2 },
                        { kind: NodeKind.IntLiteral, value: 3 },
                        { kind: NodeKind.IntLiteral, value: 4 }
                    ]
                },
                property: { kind: NodeKind.Identifier, name: "map" },
                computed: false
            },
            args: [
                {
                    kind: NodeKind.ArrowFunctionExpression,
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "it" }
                        }
                    ],
                    body: { kind: NodeKind.Identifier, name: "it" }
                }
            ]
        });

        expect(parseExpression(tokenizeReader("[1,2,3,4].map() { it }"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.ArrayLiteral,
                    elements: [
                        { kind: NodeKind.IntLiteral, value: 1 },
                        { kind: NodeKind.IntLiteral, value: 2 },
                        { kind: NodeKind.IntLiteral, value: 3 },
                        { kind: NodeKind.IntLiteral, value: 4 }
                    ]
                },
                property: { kind: NodeKind.Identifier, name: "map" },
                computed: false
            },
            args: [
                {
                    kind: NodeKind.ArrowFunctionExpression,
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "it" }
                        }
                    ],
                    body: { kind: NodeKind.Identifier, name: "it" }
                }
            ]
        });

        expect(parseExpression(tokenizeReader("[1,2,3,4].map { a, b, c -> a + b + c }"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.ArrayLiteral,
                    elements: [
                        { kind: NodeKind.IntLiteral, value: 1 },
                        { kind: NodeKind.IntLiteral, value: 2 },
                        { kind: NodeKind.IntLiteral, value: 3 },
                        { kind: NodeKind.IntLiteral, value: 4 }
                    ]
                },
                property: { kind: NodeKind.Identifier, name: "map" },
                computed: false
            },
            args: [
                {
                    kind: NodeKind.ArrowFunctionExpression,
                    parameters: [
                        { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "a" } },
                        { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "b" } },
                        { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "c" } }
                    ],
                    body: {
                        kind: NodeKind.BinaryExpression,
                        operator: "+",
                        left: {
                            kind: NodeKind.BinaryExpression,
                            operator: "+",
                            left: { kind: NodeKind.Identifier, name: "a" },
                            right: { kind: NodeKind.Identifier, name: "b" }
                        },
                        right: { kind: NodeKind.Identifier, name: "c" }
                    }
                }
            ]
        });

        expect(parseExpression(tokenizeReader("[1,2,3,4].map { a: number, b: number, c: number -> a + b + c }"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.ArrayLiteral,
                    elements: [
                        { kind: NodeKind.IntLiteral, value: 1 },
                        { kind: NodeKind.IntLiteral, value: 2 },
                        { kind: NodeKind.IntLiteral, value: 3 },
                        { kind: NodeKind.IntLiteral, value: 4 }
                    ]
                },
                property: { kind: NodeKind.Identifier, name: "map" },
                computed: false
            },
            args: [
                {
                    kind: NodeKind.ArrowFunctionExpression,
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "a" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                        },
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "b" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                        },
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "c" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                        }
                    ],
                    body: {
                        kind: NodeKind.BinaryExpression,
                        operator: "+",
                        left: {
                            kind: NodeKind.BinaryExpression,
                            operator: "+",
                            left: { kind: NodeKind.Identifier, name: "a" },
                            right: { kind: NodeKind.Identifier, name: "b" }
                        },
                        right: { kind: NodeKind.Identifier, name: "c" }
                    }
                }
            ]
        });

        const multiStatement = parseExpression(
            tokenizeReader("new Promise({ resolve, reject ->\n  setTimeout(resolve, 1)\n  setTimeout(reject, 2)\n})")
        ) as any;
        const lambda = multiStatement.args[0];
        expect(lambda.kind).toBe(NodeKind.ArrowFunctionExpression);
        expect(lambda.parameters.map((parameter: any) => parameter.name.name)).toEqual([
            "resolve",
            "reject"
        ]);
        expect(lambda.body.kind).toBe(NodeKind.BlockStatement);
        expect(lambda.body.body.length).toBe(2);
        expect(lambda.body.body[0].kind).toBe(NodeKind.ExprStatement);
        expect(lambda.body.body[1].kind).toBe(NodeKind.ReturnStatement);
        expect(lambda.body.body[1].expression.kind).toBe(NodeKind.CallExpression);

        const implicitItBlock = parseExpression(
            tokenizeReader("[1,2,3].map {\n  const doubled = it * 2\n  doubled + 1\n}")
        ) as any;
        const implicitItLambda = implicitItBlock.args[0];
        expect(implicitItLambda.parameters.map((parameter: any) => parameter.name.name)).toEqual(["it"]);
        expect(implicitItLambda.body.kind).toBe(NodeKind.BlockStatement);
        expect(implicitItLambda.body.body.map((statement: any) => statement.kind)).toEqual([
            NodeKind.VarStatement,
            NodeKind.ReturnStatement
        ]);
        expect(implicitItLambda.body.body[1].expression.kind).toBe(NodeKind.BinaryExpression);

        const braceLambdaInExpressionPosition = parseExpression(
            tokenizeReader("useEffect({ val timeout = schedule({ count++ }, 1000)\nreturn { clearTimeout(timeout) }\n}, [count])")
        ) as any;
        const effectLambda = braceLambdaInExpressionPosition.args[0];
        expect(effectLambda.kind).toBe(NodeKind.ArrowFunctionExpression);
        expect(effectLambda.body.kind).toBe(NodeKind.BlockStatement);
        expect(effectLambda.body.body.map((statement: any) => statement.kind)).toEqual([
            NodeKind.VarStatement,
            NodeKind.ReturnStatement
        ]);
        expect(effectLambda.body.body[0].initializer.args[0].kind).toBe(NodeKind.ArrowFunctionExpression);
        expect(effectLambda.body.body[1].expression.kind).toBe(NodeKind.ArrowFunctionExpression);
    });

    it("supports object and array destructuring in brace lambda parameters", () => {
        const objectLambda = parseExpression(tokenizeReader("events.on('score') { { amount, points } -> amount + points }")) as any;
        expect(objectLambda.args[1].parameters[0]).toEqual({
            kind: NodeKind.FunctionParameter,
            name: {
                kind: NodeKind.ObjectBindingPattern,
                elements: [
                    { kind: NodeKind.BindingElement, name: { kind: NodeKind.Identifier, name: "amount" }, shorthand: true },
                    { kind: NodeKind.BindingElement, name: { kind: NodeKind.Identifier, name: "points" }, shorthand: true }
                ]
            }
        });

        const arrayLambda = parseExpression(tokenizeReader("pairs.map({ [left, right] -> left + right })")) as any;
        expect(arrayLambda.args[0].parameters[0]).toEqual({
            kind: NodeKind.FunctionParameter,
            name: {
                kind: NodeKind.ArrayBindingPattern,
                elements: [
                    { kind: NodeKind.BindingElement, name: { kind: NodeKind.Identifier, name: "left" } },
                    { kind: NodeKind.BindingElement, name: { kind: NodeKind.Identifier, name: "right" } }
                ]
            }
        });
    });

    it("parses sync and async modifiers on tail lambdas", () => {
        const syncCall = parseExpression(tokenizeReader('variable.test("demo") sync { run(it) }')) as any;
        const asyncCall = parseExpression(tokenizeReader('variable.test("demo") async { await run(it) }')) as any;
        const syncArgument = parseExpression(tokenizeReader('variable.test("demo", sync { run(it) })')) as any;
        const asyncArgument = parseExpression(tokenizeReader('variable.test("demo", async { await run(it) })')) as any;

        expect(syncCall.args[1]).toMatchObject({
            kind: NodeKind.ArrowFunctionExpression,
            sync: true,
            parameters: [{ name: { name: "it" } }]
        });
        expect(asyncCall.args[1]).toMatchObject({
            kind: NodeKind.ArrowFunctionExpression,
            async: true,
            parameters: [{ name: { name: "it" } }]
        });
        expect(syncArgument.args[1]).toMatchObject({
            kind: NodeKind.ArrowFunctionExpression,
            sync: true,
            parameters: [{ name: { name: "it" } }]
        });
        expect(asyncArgument.args[1]).toMatchObject({
            kind: NodeKind.ArrowFunctionExpression,
            async: true,
            parameters: [{ name: { name: "it" } }]
        });
    });

    it("parses receiver-block shorthand and labeled this expressions", () => {
        const expression = parseExpression(tokenizeReader(
            "Point(10, 20). { demo { this@demo.x = 20; this@apply.y = 30 } }"
        )) as any;

        expect(expression).toMatchObject({
            kind: NodeKind.CallExpression,
            receiverBlockShorthand: true,
            callee: { kind: NodeKind.CallExpression }
        });
        const outerLambda = expression.args[0];
        const nestedCall = outerLambda.body.kind === NodeKind.BlockStatement
            ? outerLambda.body.body[0].expression
            : outerLambda.body;
        expect(nestedCall.args[0].body.body[0].expression.left.object).toMatchObject({
            kind: NodeKind.Identifier,
            name: "this",
            receiverLabel: "demo"
        });
        expect(nestedCall.args[0].body.body[1].expression.left.object).toMatchObject({
            kind: NodeKind.Identifier,
            name: "this",
            receiverLabel: "apply"
        });
    });

    it("builds an AST for new expression variants", () => {
        expect(parseExpression(tokenizeReader("new instance()"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: { kind: NodeKind.Identifier, name: "instance" },
            args: []
        });

        expect(parseExpression(tokenizeReader("new instance"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: { kind: NodeKind.Identifier, name: "instance" }
        });

        expect(parseExpression(tokenizeReader("new hello.world[0].test(arg1, arg2)"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.MemberExpression,
                    object: {
                        kind: NodeKind.MemberExpression,
                        object: { kind: NodeKind.Identifier, name: "hello" },
                        property: { kind: NodeKind.Identifier, name: "world" },
                        computed: false
                    },
                    property: { kind: NodeKind.IntLiteral, value: 0 },
                    computed: true
                },
                property: { kind: NodeKind.Identifier, name: "test" },
                computed: false
            },
            args: [
                { kind: NodeKind.Identifier, name: "arg1" },
                { kind: NodeKind.Identifier, name: "arg2" }
            ]
        });

        expect(parseExpression(tokenizeReader("new Map<string, string>()"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: { kind: NodeKind.Identifier, name: "Map" },
            args: [],
            typeArguments: [
                { kind: NodeKind.Identifier, name: "string" },
                { kind: NodeKind.Identifier, name: "string" }
            ]
        });

        expect(parseExpression(tokenizeReader("new Date(value).toLocaleTimeString()"))).toEqual({
            kind: NodeKind.CallExpression,
            callee: {
                kind: NodeKind.MemberExpression,
                object: {
                    kind: NodeKind.NewExpression,
                    callee: { kind: NodeKind.Identifier, name: "Date" },
                    args: [{ kind: NodeKind.Identifier, name: "value" }]
                },
                property: { kind: NodeKind.Identifier, name: "toLocaleTimeString" },
                computed: false
            },
            args: []
        });

        expect(parseExpression(tokenizeReader("new Promise { resolve, reject -> resolve(123) }"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: { kind: NodeKind.Identifier, name: "Promise" },
            args: [
                {
                    kind: NodeKind.ArrowFunctionExpression,
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "resolve" }
                        },
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "reject" }
                        }
                    ],
                    body: {
                        kind: NodeKind.CallExpression,
                        callee: { kind: NodeKind.Identifier, name: "resolve" },
                        args: [{ kind: NodeKind.IntLiteral, value: 123 }]
                    }
                }
            ]
        });
    });

    it("treats a trailing comma after shorthand object members as an object literal, not a brace lambda", () => {
        expect(parseExpression(tokenizeReader("new Text({ width, })"))).toEqual({
            kind: NodeKind.NewExpression,
            callee: { kind: NodeKind.Identifier, name: "Text" },
            args: [
                {
                    kind: NodeKind.ObjectLiteral,
                    trailingComma: true,
                    properties: [
                        {
                            kind: NodeKind.ObjectProperty,
                            key: { kind: NodeKind.Identifier, name: "width" },
                            value: { kind: NodeKind.Identifier, name: "width" },
                            shorthand: true
                        }
                    ]
                }
            ]
        });
    });

    it("keeps singleton shorthand braces as object literals in TypeScript mode", () => {
        expect(parseExpression(tokenizeReader("condition ? { value } : {}"), { language: "typescript" })).toMatchObject({
            kind: NodeKind.ConditionalExpression,
            consequent: {
                kind: NodeKind.ObjectLiteral,
                properties: [{ kind: NodeKind.ObjectProperty, shorthand: true }]
            }
        });
    });

    it("parses all requested compound assignment operators", () => {
        const operators = ["+=", "-=", "%=", "*=", "**=", "/=", "&=", "|=", "^=", "&&=", "||=", "??=", "<<=", ">>=", ">>>="] as const;

        for (const operator of operators) {
            expect(parseExpression(tokenizeReader(`a ${operator} 1
`))).toEqual({
                kind: NodeKind.AssignmentExpression,
                operator,
                left: { kind: NodeKind.Identifier, name: "a" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            });
        }
    });

    it("parses all requested shift operators", () => {
        const operators = ["<<", ">>", ">>>"] as const;

        for (const operator of operators) {
            expect(parseExpression(tokenizeReader(`a ${operator} 1
`))).toEqual({
                kind: NodeKind.BinaryExpression,
                operator,
                left: { kind: NodeKind.Identifier, name: "a" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            });
        }
    });

    it("reports member-access parse errors at the trailing dot token", () => {
        try {
            parseExpression(tokenizeReader("a.b['d']."));
            throw new Error("Expected parseExpression to throw");
        } catch (error) {
            expect(error).toBeInstanceOf(ParseError);
            const parseError = error as ParseError;
            expect(parseError.message).toBe("Expected identifier after '.'");
            expect(parseError.token?.value).toBe(".");
        }
    });

    it("reports safe member-access parse errors at the trailing ?.", () => {
        try {
            parseExpression(tokenizeReader("a?."));
            throw new Error("Expected parseExpression to throw");
        } catch (error) {
            expect(error).toBeInstanceOf(ParseError);
            const parseError = error as ParseError;
            expect(parseError.message).toBe("Expected identifier after '?.'");
            expect(parseError.token?.value).toBe("?.");
        }
    });
})
