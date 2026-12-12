import { NodeKind } from "compiler/ast/ast";
import { describe, expect, it } from "../test/expect";
import dedent from "compiler/utils/dedent";
import { Parser, parseFile, parseStatement } from "./parser";
import { tokenizeReader } from "./tokenizer";
import type { ClassStatement } from "compiler/ast/ast";

describe("parseStatement", () => {
    it("parses debugger and empty statements", () => {
        expect(parseStatement(tokenizeReader("debugger"))).toEqual({ kind: NodeKind.DebuggerStatement });
        expect(parseStatement(tokenizeReader(";"))).toEqual({ kind: NodeKind.EmptyStatement });
        expect(parseStatement(tokenizeReader("while (ready);"))).toEqual({
            kind: NodeKind.WhileStatement,
            condition: { kind: NodeKind.Identifier, name: "ready" },
            body: { kind: NodeKind.EmptyStatement }
        });
    });

    it("parses multiple variable declarations separated by commas", () => {
        expect(parseStatement(tokenizeReader("val a = 10 * 2, lol = true"))).toEqual({
            kind: NodeKind.VarStatement,
            declarationKind: "val",
            name: { kind: NodeKind.Identifier, name: "a" },
            initializer: {
                kind: NodeKind.BinaryExpression,
                operator: "*",
                left: { kind: NodeKind.IntLiteral, value: 10 },
                right: { kind: NodeKind.IntLiteral, value: 2 }
            },
            declarations: [
                {
                    kind: NodeKind.VarDeclarator,
                    name: { kind: NodeKind.Identifier, name: "a" },
                    initializer: {
                        kind: NodeKind.BinaryExpression,
                        operator: "*",
                        left: { kind: NodeKind.IntLiteral, value: 10 },
                        right: { kind: NodeKind.IntLiteral, value: 2 }
                    }
                },
                {
                    kind: NodeKind.VarDeclarator,
                    name: { kind: NodeKind.Identifier, name: "lol" },
                    initializer: { kind: NodeKind.BooleanLiteral, value: true }
                }
            ]
        });
    });

    it("parses a do-while statement with single-statement body", () => {
        expect(parseStatement(tokenizeReader("do let x = 1 while (x + 1)"))).toEqual({
            kind: NodeKind.DoWhileStatement,
            body: {
                kind: NodeKind.VarStatement,
                declarationKind: "let",
                name: { kind: NodeKind.Identifier, name: "x" },
                initializer: { kind: NodeKind.IntLiteral, value: 1 }
            },
            condition: {
                kind: NodeKind.BinaryExpression,
                operator: "+",
                left: { kind: NodeKind.Identifier, name: "x" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            }
        });
    });

    it("supports val declaration in for initializer in vexa mode", () => {
        expect(parseStatement(tokenizeReader("for (val i = 0; i < 1; i += 1) break"), { language: "vexa" })).toEqual({
            kind: NodeKind.ForStatement,
            initializer: {
                kind: NodeKind.VarStatement,
                declarationKind: "val",
                name: { kind: NodeKind.Identifier, name: "i" },
                initializer: { kind: NodeKind.IntLiteral, value: 0 }
            },
            condition: {
                kind: NodeKind.BinaryExpression,
                operator: "<",
                left: { kind: NodeKind.Identifier, name: "i" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            },
            update: {
                kind: NodeKind.AssignmentExpression,
                operator: "+=",
                left: { kind: NodeKind.Identifier, name: "i" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            },
            body: {
                kind: NodeKind.BreakStatement
            }
        });
    });

    it("parses VexaScript for-in without declaration keyword", () => {
        expect(parseStatement(tokenizeReader("for (value in iterable) break"), { language: "vexa" })).toEqual({
            kind: NodeKind.ForStatement,
            iterationKind: "in",
            iterator: { kind: NodeKind.Identifier, name: "value" },
            iterable: { kind: NodeKind.Identifier, name: "iterable" },
            body: {
                kind: NodeKind.BreakStatement
            }
        });
    });

    it("parses VexaScript for-of without declaration keyword", () => {
        expect(parseStatement(tokenizeReader("for (value of 0 ... 10) break"), { language: "vexa" })).toEqual({
            kind: NodeKind.ForStatement,
            iterationKind: "of",
            iterator: { kind: NodeKind.Identifier, name: "value" },
            iterable: {
                kind: NodeKind.RangeExpression,
                start: { kind: NodeKind.IntLiteral, value: 0 },
                end: { kind: NodeKind.IntLiteral, value: 10 },
                exclusive: false
            },
            body: {
                kind: NodeKind.BreakStatement
            }
        });
    });

    it("parses array shorthand extension receivers", () => {
        expect(parseStatement(tokenizeReader("fun <T> T[].second(): T { return this[1] }"))).toMatchObject({
            kind: NodeKind.FunctionStatement,
            receiverType: { kind: NodeKind.Identifier, name: "Array" },
            receiverTypeArguments: [{ kind: NodeKind.Identifier, name: "T" }],
            typeParameters: [
                { kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "T" } }
            ],
            name: { kind: NodeKind.Identifier, name: "second" },
            returnType: { kind: NodeKind.Identifier, name: "T" }
        });
        expect(parseStatement(tokenizeReader("val <T> T[].firstItem: T => this[0]"))).toMatchObject({
            kind: NodeKind.VarStatement,
            receiverType: { kind: NodeKind.Identifier, name: "Array" },
            receiverTypeArguments: [{ kind: NodeKind.Identifier, name: "T" }],
            typeParameters: [
                { kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "T" } }
            ],
            name: { kind: NodeKind.Identifier, name: "firstItem" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "T" }
        });
    });

    it("parses unchecked vars and class init blocks", () => {
        expect(parseStatement(tokenizeReader("class Demo {\nvar! value: int\ninit { value = 1 }\n}"))).toMatchObject({
            kind: NodeKind.ClassStatement,
            members: [
                {
                    kind: NodeKind.ClassFieldMember,
                    declarationKind: "var",
                    uncheckedInitialization: true,
                    name: { kind: NodeKind.Identifier, name: "value" }
                }
            ],
            initBlocks: [
                {
                    kind: NodeKind.ClassInitBlock,
                    body: {
                        kind: NodeKind.BlockStatement,
                        body: [{ kind: NodeKind.ExprStatement }]
                    }
                }
            ]
        });

        expect(parseStatement(tokenizeReader("var! later: int"))).toMatchObject({
            kind: NodeKind.VarStatement,
            declarationKind: "var",
            uncheckedInitialization: true,
            name: { kind: NodeKind.Identifier, name: "later" }
        });
    });

    it("parses computed class methods like [Symbol.asyncIterator]()", () => {
        expect(
            parseStatement(
                tokenizeReader("class Stream {\nasync *[Symbol.asyncIterator](): AsyncGenerator<int> { yield 1 }\n}", { jsx: false }),
                { language: "typescript" }
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Stream" },
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    async: true,
                    generator: true,
                    computed: true,
                    computedKey: {
                        kind: NodeKind.MemberExpression,
                        object: { kind: NodeKind.Identifier, name: "Symbol" },
                        property: { kind: NodeKind.Identifier, name: "asyncIterator" },
                        computed: false
                    },
                    name: { kind: NodeKind.Identifier, name: "[Symbol.asyncIterator]" },
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "AsyncGenerator<int>" },
                    body: {
                        kind: NodeKind.BlockStatement,
                        body: [
                            {
                                kind: NodeKind.ExprStatement,
                                expression: {
                                    kind: NodeKind.UnaryExpression,
                                    operator: "yield",
                                    argument: { kind: NodeKind.IntLiteral, value: 1 }
                                }
                            }
                        ]
                    }
                }
            ]
        });
    });

    it("parses computed class accessors in TypeScript declarations", () => {
        expect(
            parseStatement(
                tokenizeReader("declare class Request {\nget [MATCH_RESULT](): Result<string>\n}", { jsx: false }),
                { language: "typescript" }
            )
        ).toMatchObject({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Request" },
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "get",
                    computed: true,
                    computedKey: { kind: NodeKind.Identifier, name: "MATCH_RESULT" },
                    name: { kind: NodeKind.Identifier, name: "[MATCH_RESULT]" },
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "Result<string>" }
                }
            ]
        });
    });

    it("parses compound accessor block with implicit newValue setter parameter", () => {
        expect(
            parseStatement(
                tokenizeReader("class Point {\n  var x: int {\n    set { _x = newValue }\n    get { return _x }\n  }\n}")
            )
        ).toMatchObject({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Point" },
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "get",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "int" }
                },
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "set",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "newValue" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "int" }
                        }
                    ]
                }
            ]
        });
    });

    it("parses compound accessor block with explicit setter parameter name", () => {
        expect(
            parseStatement(
                tokenizeReader("class Point {\n  var x: int {\n    set(value) { _x = value }\n    get { return _x }\n  }\n}")
            )
        ).toMatchObject({
            kind: NodeKind.ClassStatement,
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "get",
                    name: { kind: NodeKind.Identifier, name: "x" }
                },
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "set",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    parameters: [{ kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "value" } }]
                }
            ]
        });
    });

    it("parses compound accessor block with typed setter parameter and arrow getter", () => {
        expect(
            parseStatement(
                tokenizeReader("class Point {\n  var x: int {\n    set(value: int) { _x = value }\n    get => _x\n  }\n}")
            )
        ).toMatchObject({
            kind: NodeKind.ClassStatement,
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "get",
                    name: { kind: NodeKind.Identifier, name: "x" }
                },
                {
                    kind: NodeKind.ClassMethodMember,
                    accessorKind: "set",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "value" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "int" }
                        }
                    ]
                }
            ]
        });
    });

    it("parses compound accessor block with getter defined first", () => {
        expect(
            parseStatement(
                tokenizeReader("class Point {\n  var x: int {\n    get { return _x }\n    set { _x = newValue }\n  }\n}")
            )
        ).toMatchObject({
            kind: NodeKind.ClassStatement,
            members: [
                { kind: NodeKind.ClassMethodMember, accessorKind: "get", name: { kind: NodeKind.Identifier, name: "x" } },
                { kind: NodeKind.ClassMethodMember, accessorKind: "set", name: { kind: NodeKind.Identifier, name: "x" } }
            ]
        });
    });

    it("parses private class fields and methods that reference them", () => {
        expect(
            parseStatement(
                tokenizeReader("class Counter { #value = 1\nread(): int { return this.#value } }"),
                { language: "typescript" }
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Counter" },
            members: [
                {
                    kind: NodeKind.ClassFieldMember,
                    name: { kind: NodeKind.Identifier, name: "#value" },
                    initializer: { kind: NodeKind.IntLiteral, value: 1 }
                },
                {
                    kind: NodeKind.ClassMethodMember,
                    name: { kind: NodeKind.Identifier, name: "read" },
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "int" },
                    body: {
                        kind: NodeKind.BlockStatement,
                        body: [
                            {
                                kind: NodeKind.ReturnStatement,
                                expression: {
                                    kind: NodeKind.MemberExpression,
                                    object: { kind: NodeKind.Identifier, name: "this" },
                                    property: { kind: NodeKind.Identifier, name: "#value" },
                                    computed: false
                                }
                            }
                        ]
                    }
                }
            ]
        });
    });

    it("rejects parameter properties outside constructors", () => {
        expect(() => parseStatement(tokenizeReader("fun demo(public value: string) {}"))).toThrow(
            "Parameter properties are only allowed in constructors"
        );
        expect(() => parseStatement(tokenizeReader("class Demo { run(private value: string) {} }"))).toThrow(
            "Parameter properties are only allowed in constructors"
        );
        expect(() => parseStatement(tokenizeReader("class Demo { constructor(public ...values: string[]) {} }"))).toThrow(
            "A parameter property cannot be a rest parameter"
        );
        expect(() => parseStatement(tokenizeReader("class Demo { constructor(public this: Demo) {} }"))).toThrow(
            "A this parameter cannot be a parameter property"
        );
    });

    it("parses class method signatures without body as semantic-level missing body", () => {
        expect(
            parseStatement(
                tokenizeReader("class Demo {\n  say(): number\n}")
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Demo" },
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    name: { kind: NodeKind.Identifier, name: "say" },
                    missingBody: true,
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "number" },
                    body: { kind: NodeKind.BlockStatement, body: [] }
                }
            ]
        });
    });

    it("parses annotations on class field and method members", () => {
        const statement = parseStatement(
            tokenizeReader(dedent`
                class Test extends Behaviour {
                  @Range(1, 10)
                  var scale: number
                  @Deprecated
                  fun init() {}
                }
            `),
            { language: "vexa" }
        ) as ClassStatement;

        const field = statement.members[0]!;
        const method = statement.members[1]!;
        expect(field.kind).toBe(NodeKind.ClassFieldMember);
        expect(field.annotations?.map((annotation) => annotation.name.name)).toEqual(["Range"]);
        expect(field.annotations?.[0]?.args).toHaveLength(2);

        expect(method.kind).toBe(NodeKind.ClassMethodMember);
        expect(method.annotations?.map((annotation) => annotation.name.name)).toEqual(["Deprecated"]);
        expect(method.annotations?.[0]?.args).toEqual([]);
    });

    it("stacks multiple annotations on a single class member", () => {
        const statement = parseStatement(
            tokenizeReader(dedent`
                class Test {
                  @Range(0.1, 10.0)
                  @Tooltip("scale factor")
                  var scale: number
                }
            `),
            { language: "vexa" }
        ) as ClassStatement;

        expect(statement.members[0]?.annotations?.map((annotation) => annotation.name.name)).toEqual([
            "Range",
            "Tooltip"
        ]);
    });

    it("parses optional static class method signatures in TypeScript ambient classes", () => {
        expect(
            parseStatement(
                tokenizeReader(dedent`
                    export abstract class Component<P, S> {
                      static getDerivedStateFromProps?(props: Readonly<P>, state: Readonly<S>): Partial<S> | null;
                    }
                `.trim()),
                { language: "typescript" }
            )
        ).toEqual({
            kind: NodeKind.ExportStatement,
            declaration: {
                kind: NodeKind.ClassStatement,
                abstract: true,
                name: { kind: NodeKind.Identifier, name: "Component" },
                typeParameters: [
                    { kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "P" } },
                    { kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "S" } }
                ],
                members: [
                    {
                        kind: NodeKind.ClassMethodMember,
                        name: { kind: NodeKind.Identifier, name: "getDerivedStateFromProps" },
                        isStatic: true,
                        optional: true,
                        missingBody: true,
                        parameters: [
                            {
                                kind: NodeKind.FunctionParameter,
                                name: { kind: NodeKind.Identifier, name: "props" },
                                typeAnnotation: { kind: NodeKind.Identifier, name: "Readonly<P>" }
                            },
                            {
                                kind: NodeKind.FunctionParameter,
                                name: { kind: NodeKind.Identifier, name: "state" },
                                typeAnnotation: { kind: NodeKind.Identifier, name: "Readonly<S>" }
                            }
                        ],
                        returnType: { kind: NodeKind.Identifier, name: "Partial<S> | null" },
                        body: { kind: NodeKind.BlockStatement, body: [] }
                    }
                ]
            }
        });
    });

    it("preserves an explicitly empty primary constructor", () => {
        expect(parseStatement(tokenizeReader("class Child() extends Base {}"))).toMatchObject({
            kind: NodeKind.ClassStatement,
            name: { name: "Child" },
            primaryConstructorParameters: [],
            extendsType: { name: "Base" }
        });
    });

    it("parses constrained type parameters", () => {
        const ast = new Parser(
            tokenizeReader("class Repository<T extends Entity, K extends string> {}")
        ).parseFile();

        expect(ast.body[0]).toMatchObject({
            kind: NodeKind.ClassStatement,
            typeParameters: [
                {
                    kind: NodeKind.TypeParameter,
                    name: { kind: NodeKind.Identifier, name: "T" },
                    constraint: { kind: NodeKind.Identifier, name: "Entity" }
                },
                {
                    kind: NodeKind.TypeParameter,
                    name: { kind: NodeKind.Identifier, name: "K" },
                    constraint: { kind: NodeKind.Identifier, name: "string" }
                }
            ]
        });
    });

    it("parses surplus extends/implements clauses into extra heritage lists", () => {
        expect(
            parseStatement(
                tokenizeReader("class Demo extends A extends B implements I implements J, K {}")
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Demo" },
            extendsType: { kind: NodeKind.Identifier, name: "A" },
            implementsTypes: [{ kind: NodeKind.Identifier, name: "I" }],
            extraExtendsTypes: [{ kind: NodeKind.Identifier, name: "B" }],
            extraImplementsTypes: [
                { kind: NodeKind.Identifier, name: "J" },
                { kind: NodeKind.Identifier, name: "K" }
            ],
            members: []
        });
    });

    it("parses vexa class colon syntax: BaseShape, Shape, Comparable<Circle>", () => {
        expect(
            parseStatement(
                tokenizeReader("class Circle : BaseShape, Shape, Comparable<Circle> {}"),
                { language: "vexa" }
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Circle" },
            extendsType: { kind: NodeKind.Identifier, name: "BaseShape" },
            implementsTypes: [
                { kind: NodeKind.Identifier, name: "Shape" },
                { kind: NodeKind.Identifier, name: "Comparable<Circle>" }
            ],
            members: []
        });
    });

    it("parses vexa class colon syntax with single base type", () => {
        expect(
            parseStatement(
                tokenizeReader("class Foo : Bar {}"),
                { language: "vexa" }
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Foo" },
            extendsType: { kind: NodeKind.Identifier, name: "Bar" },
            members: []
        });
    });

    it("parses union, intersection, literal, and tuple type annotations", () => {
        expect(parseStatement(tokenizeReader("let value: string | number | null"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "string | number | null" }
        });
        expect(parseStatement(tokenizeReader("let maybe: any?"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "any?" }
        });
        expect(parseStatement(tokenizeReader("let values: T?[]"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "T?[]" }
        });
        expect(parseStatement(tokenizeReader("let callback: (() => void)?"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "(() => void)?" }
        });
        expect(parseStatement(tokenizeReader("let value: A & B"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "A & B" }
        });
        expect(parseStatement(tokenizeReader("let status: \"ok\" | false"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: '"ok" | false' }
        });
        expect(parseStatement(tokenizeReader("let pair: [string, int]"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "[string, int]" }
        });
        expect(parseStatement(tokenizeReader("let frames: [int, number, Animation][]"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "[int, number, Animation][]" }
        });
        expect(parseStatement(tokenizeReader("let path: [EventTarget?]"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "[EventTarget?]" }
        });
        expect(parseStatement(tokenizeReader("let point: { x: int; y?: string }"))).toMatchObject({
            kind: NodeKind.VarStatement,
            typeAnnotation: { kind: NodeKind.Identifier, name: "{ x: int, y?: string }" }
        });
    });

    it("parses template-literal and import-member generic type annotations", () => {
        expect(parseStatement(tokenizeReader("type UUID = `${string}-${string}-${string}-${string}-${string}`", { jsx: false }), { language: "typescript" })).toMatchObject({
            kind: NodeKind.TypeAliasStatement,
            targetType: { kind: NodeKind.Identifier, name: "`${string}-${string}-${string}-${string}-${string}`" }
        });
        expect(parseStatement(tokenizeReader("type Stream<R = any> = typeof globalThis extends { onmessage: any } ? {} : import(\"stream/web\").ReadableStream<R>", { jsx: false }), { language: "typescript" })).toMatchObject({
            kind: NodeKind.TypeAliasStatement,
            targetType: { kind: NodeKind.Identifier, name: 'typeof globalThis extends { onmessage: any } ? {  } : import("stream/web").ReadableStream<R>' }
        });
    });

    it("rejects interface statements without braces in typescript mode", () => {
        expect(() =>
            parseStatement(tokenizeReader("interface MyInterface"), {
                language: "typescript"
            })
        ).toThrow("Expected '{' to start interface body");
    });

    it("parses class statement without braces in vexa mode", () => {
        expect(parseStatement(tokenizeReader("class Point"))).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Point" },
            members: []
        });

        expect(parseStatement(tokenizeReader("class Point(val x: number, val y: number)"))).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Point" },
            primaryConstructorParameters: [
                {
                    kind: NodeKind.ClassPrimaryConstructorParameter,
                    declarationKind: "val",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                },
                {
                    kind: NodeKind.ClassPrimaryConstructorParameter,
                    declarationKind: "val",
                    name: { kind: NodeKind.Identifier, name: "y" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                }
            ],
            members: []
        });

        expect(parseStatement(tokenizeReader("class Point(x: number, y: number)"))).toEqual({
            kind: NodeKind.ClassStatement,
            name: { kind: NodeKind.Identifier, name: "Point" },
            primaryConstructorParameters: [
                {
                    kind: NodeKind.ClassPrimaryConstructorParameter,
                    declarationKind: "const",
                    name: { kind: NodeKind.Identifier, name: "x" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                },
                {
                    kind: NodeKind.ClassPrimaryConstructorParameter,
                    declarationKind: "const",
                    name: { kind: NodeKind.Identifier, name: "y" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                }
            ],
            members: []
        });
    });

    it("rejects class primary constructor syntax in typescript parser mode", () => {
        expect(() =>
            parseStatement(tokenizeReader("class Point(val x: number, val y: number) {}"), {
                language: "typescript"
            })
        ).toThrow("Class primary constructor syntax is only available in VexaScript mode");
    });

    it("treats 'val' as identifier in typescript parser mode", () => {
        expect(parseStatement(tokenizeReader("val = 1"), { language: "typescript" })).toEqual({
            kind: NodeKind.ExprStatement,
            expression: {
                kind: NodeKind.AssignmentExpression,
                operator: "=",
                left: { kind: NodeKind.Identifier, name: "val" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            }
        });
    });

    it("treats 'fun' as identifier in typescript parser mode", () => {
        expect(parseStatement(tokenizeReader("fun = 1"), { language: "typescript" })).toEqual({
            kind: NodeKind.ExprStatement,
            expression: {
                kind: NodeKind.AssignmentExpression,
                operator: "=",
                left: { kind: NodeKind.Identifier, name: "fun" },
                right: { kind: NodeKind.IntLiteral, value: 1 }
            }
        });
    });

    it("parses additional ambient declaration forms", () => {
        const program = parseFile(tokenizeReader(dedent`
            declare type Id = string;
            declare abstract class Service { abstract run(id: Id): void }
            export declare const service: Service;
            export declare function create(id: Id): Service;
        `.trimEnd()), { language: "typescript" });

        expect(program.body).toMatchObject([
            { kind: NodeKind.TypeAliasStatement, declared: true, name: { name: "Id" }, targetType: { name: "string" } },
            { kind: NodeKind.ClassStatement, declared: true, abstract: true, name: { name: "Service" } },
            { kind: NodeKind.ExportStatement, declaration: { kind: NodeKind.VarStatement, declared: true, name: { name: "service" } } },
            {
                kind: NodeKind.ExportStatement,
                declaration: {
                    kind: NodeKind.FunctionStatement,
                    declared: true,
                    name: { name: "create" },
                    parameters: [{ name: { name: "id" }, typeAnnotation: { name: "Id" } }],
                    returnType: { name: "Service" }
                }
            }
        ]);
    });

    it("parses string-named ambient external modules in typescript mode", () => {
        expect(
            parseStatement(tokenizeReader('declare module "pixi.js" { export = PIXI; }'), { language: "typescript" })
        ).toEqual({
            kind: NodeKind.NamespaceStatement,
            declared: true,
            declarationKind: "module",
            externalModuleName: { kind: NodeKind.StringLiteral, value: "pixi.js" },
            body: {
                kind: NodeKind.BlockStatement,
                body: [{
                    kind: NodeKind.ExprStatement,
                    expression: { kind: NodeKind.Identifier, name: "PIXI" }
                }]
            }
        });
    });

    it("parses dotted ambient namespace bodies in typescript mode", () => {
        expect(
            parseStatement(tokenizeReader("declare namespace Company.Tools {\nexport interface Config { name: string }\nexport const version: string;\n}"), { language: "typescript" })
        ).toEqual({
            kind: NodeKind.NamespaceStatement,
            declared: true,
            declarationKind: "namespace",
            names: [
                { kind: NodeKind.Identifier, name: "Company" },
                { kind: NodeKind.Identifier, name: "Tools" }
            ],
            body: {
                kind: NodeKind.BlockStatement,
                body: [
                    {
                        kind: NodeKind.ExportStatement,
                        declaration: {
                            kind: NodeKind.InterfaceStatement,
                            declared: true,
                            name: { kind: NodeKind.Identifier, name: "Config" },
                            members: [{ kind: NodeKind.InterfacePropertyMember, name: { kind: NodeKind.Identifier, name: "name" }, typeAnnotation: { kind: NodeKind.Identifier, name: "string" } }]
                        }
                    },
                    {
                        kind: NodeKind.ExportStatement,
                        declaration: {
                            kind: NodeKind.VarStatement,
                            declarationKind: "const",
                            declared: true,
                            name: { kind: NodeKind.Identifier, name: "version" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "string" }
                        }
                    }
                ]
            }
        });
    });

    it("parses declare global augmentations in typescript mode", () => {
        expect(
            parseStatement(tokenizeReader("declare global {\ninterface Iterator<T> {}\ndeclare var Iterator: IteratorConstructor\n}"), { language: "typescript" })
        ).toEqual({
            kind: NodeKind.NamespaceStatement,
            declared: true,
            globalAugmentation: true,
            declarationKind: "namespace",
            body: {
                kind: NodeKind.BlockStatement,
                body: [
                    {
                        kind: NodeKind.InterfaceStatement,
                        declared: true,
                        name: { kind: NodeKind.Identifier, name: "Iterator" },
                        typeParameters: [{ kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "T" } }],
                        members: []
                    },
                    {
                        kind: NodeKind.VarStatement,
                        declared: true,
                        declarationKind: "var",
                        name: { kind: NodeKind.Identifier, name: "Iterator" },
                        typeAnnotation: { kind: NodeKind.Identifier, name: "IteratorConstructor" }
                    }
                ]
            }
        });
    });

    it("rejects string-named namespaces in typescript mode", () => {
        expect(() =>
            parseStatement(tokenizeReader('declare namespace "pixi.js" {}'), { language: "typescript" })
        ).toThrow("Expected namespace or module name after declaration keyword");
    });

    it("parses 'declare function' as a function declaration in vexa mode", () => {
        expect(
            parseStatement(
                tokenizeReader("declare function moment(inp?: moment.MomentInput, strict?: boolean): moment.Moment;"),
                { language: "vexa" }
            )
        ).toEqual({
            kind: NodeKind.FunctionStatement,
            declarationKind: "function",
            declared: true,
            name: { kind: NodeKind.Identifier, name: "moment" },
            parameters: [
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "inp" }, optional: true, typeAnnotation: { kind: NodeKind.Identifier, name: "moment.MomentInput" } },
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "strict" }, optional: true, typeAnnotation: { kind: NodeKind.Identifier, name: "boolean" } }
            ],
            returnType: { kind: NodeKind.Identifier, name: "moment.Moment" },
            missingBody: true,
            body: { kind: NodeKind.BlockStatement, body: [] }
        });
    });

    it("parses 'declare fun' as a function declaration in vexa mode", () => {
        expect(
            parseStatement(
                tokenizeReader("declare fun moment(inp?: moment.MomentInput, strict?: boolean): moment.Moment;"),
                { language: "vexa" }
            )
        ).toEqual({
            kind: NodeKind.FunctionStatement,
            declarationKind: "fun",
            declared: true,
            name: { kind: NodeKind.Identifier, name: "moment" },
            parameters: [
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "inp" }, optional: true, typeAnnotation: { kind: NodeKind.Identifier, name: "moment.MomentInput" } },
                { kind: NodeKind.FunctionParameter, name: { kind: NodeKind.Identifier, name: "strict" }, optional: true, typeAnnotation: { kind: NodeKind.Identifier, name: "boolean" } }
            ],
            returnType: { kind: NodeKind.Identifier, name: "moment.Moment" },
            missingBody: true,
            body: { kind: NodeKind.BlockStatement, body: [] }
        });
    });

    it("parses 'declare class' with signature-only members", () => {
        expect(
            parseStatement(
                tokenizeReader("declare class Console { log(a: number) }"),
                { language: "vexa" }
            )
        ).toEqual({
            kind: NodeKind.ClassStatement,
            declared: true,
            name: { kind: NodeKind.Identifier, name: "Console" },
            members: [
                {
                    kind: NodeKind.ClassMethodMember,
                    name: { kind: NodeKind.Identifier, name: "log" },
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "a" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
                        }
                    ],
                    body: { kind: NodeKind.BlockStatement, body: [] }
                }
            ]
        });
    });

    it("parses 'declare interface' with extends and members", () => {
        expect(
            parseStatement(
                tokenizeReader(
                    "declare interface Repo<T> extends Iterable<T> { find(id: int): T; items: T[] }"
                )
            )
        ).toEqual({
            kind: NodeKind.InterfaceStatement,
            declared: true,
            name: { kind: NodeKind.Identifier, name: "Repo" },
            typeParameters: [{ kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "T" } }],
            extendsTypes: [{ kind: NodeKind.Identifier, name: "Iterable<T>" }],
            members: [
                {
                    kind: NodeKind.InterfaceMethodMember,
                    name: { kind: NodeKind.Identifier, name: "find" },
                    parameters: [
                        {
                            kind: NodeKind.FunctionParameter,
                            name: { kind: NodeKind.Identifier, name: "id" },
                            typeAnnotation: { kind: NodeKind.Identifier, name: "int" }
                        }
                    ],
                    returnType: { kind: NodeKind.Identifier, name: "T" }
                },
                {
                    kind: NodeKind.InterfacePropertyMember,
                    name: { kind: NodeKind.Identifier, name: "items" },
                    typeAnnotation: { kind: NodeKind.Identifier, name: "T[]" }
                }
            ]
        });
    });

    it("parses computed interface methods like [Symbol.asyncIterator]()", () => {
        expect(
            parseStatement(
                tokenizeReader("interface Stream<T> { [Symbol.asyncIterator](): AsyncIterator<T> }", { jsx: false }),
                { language: "typescript" }
            )
        ).toEqual({
            kind: NodeKind.InterfaceStatement,
            name: { kind: NodeKind.Identifier, name: "Stream" },
            typeParameters: [{ kind: NodeKind.TypeParameter, name: { kind: NodeKind.Identifier, name: "T" } }],
            members: [
                {
                    kind: NodeKind.InterfaceMethodMember,
                    computed: true,
                    computedKey: {
                        kind: NodeKind.MemberExpression,
                        object: { kind: NodeKind.Identifier, name: "Symbol" },
                        property: { kind: NodeKind.Identifier, name: "asyncIterator" },
                        computed: false
                    },
                    name: { kind: NodeKind.Identifier, name: "[Symbol.asyncIterator]" },
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "AsyncIterator<T>" }
                }
            ]
        });
    });

    it("parses 'declare var/let/const/val' declarations", () => {
        expect(parseStatement(tokenizeReader("declare var console: Console"), { language: "vexa" })).toEqual({
            kind: NodeKind.VarStatement,
            declared: true,
            declarationKind: "var",
            name: { kind: NodeKind.Identifier, name: "console" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "Console" }
        });

        expect(parseStatement(tokenizeReader("declare let value = 1"), { language: "vexa" })).toEqual({
            kind: NodeKind.VarStatement,
            declared: true,
            declarationKind: "let",
            name: { kind: NodeKind.Identifier, name: "value" },
            initializer: { kind: NodeKind.IntLiteral, value: 1 }
        });

        expect(parseStatement(tokenizeReader("declare const ready: boolean"), { language: "typescript" })).toEqual({
            kind: NodeKind.VarStatement,
            declared: true,
            declarationKind: "const",
            name: { kind: NodeKind.Identifier, name: "ready" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "boolean" }
        });

        expect(parseStatement(tokenizeReader("declare val total: number"), { language: "vexa" })).toEqual({
            kind: NodeKind.VarStatement,
            declared: true,
            declarationKind: "val",
            name: { kind: NodeKind.Identifier, name: "total" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "number" }
        });
    });


    it("parses extension properties", () => {
        expect(parseStatement(tokenizeReader("val number.milliseconds => Duration(this)"))).toEqual({
            kind: NodeKind.VarStatement,
            declarationKind: "val",
            receiverType: { kind: NodeKind.Identifier, name: "number" },
            name: { kind: NodeKind.Identifier, name: "milliseconds" },
            initializer: {
                kind: NodeKind.CallExpression,
                callee: { kind: NodeKind.Identifier, name: "Duration" },
                args: [{ kind: NodeKind.Identifier, name: "this" }]
            }
        });

        expect(parseStatement(tokenizeReader("val number.seconds: TimeSpan => TimeSpan(this * 1000)"))).toEqual({
            kind: NodeKind.VarStatement,
            declarationKind: "val",
            receiverType: { kind: NodeKind.Identifier, name: "number" },
            name: { kind: NodeKind.Identifier, name: "seconds" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "TimeSpan" },
            initializer: {
                kind: NodeKind.CallExpression,
                callee: { kind: NodeKind.Identifier, name: "TimeSpan" },
                args: [
                    {
                        kind: NodeKind.BinaryExpression,
                        operator: "*",
                        left: { kind: NodeKind.Identifier, name: "this" },
                        right: { kind: NodeKind.IntLiteral, value: 1000 }
                    }
                ]
            }
        });

        expect(parseStatement(tokenizeReader(dedent`
            var View.point: Vec2 {
                get => Vec2(x, y)
                set { x = newValue.x; y = newValue.y }
            }
        `.trim()))).toEqual({
            kind: NodeKind.VarStatement,
            declarationKind: "var",
            receiverType: { kind: NodeKind.Identifier, name: "View" },
            name: { kind: NodeKind.Identifier, name: "point" },
            typeAnnotation: { kind: NodeKind.Identifier, name: "Vec2" },
            accessors: [
                {
                    kind: NodeKind.ClassMethodMember,
                    name: { kind: NodeKind.Identifier, name: "point" },
                    accessorKind: "get",
                    parameters: [],
                    returnType: { kind: NodeKind.Identifier, name: "Vec2" },
                    body: {
                        kind: NodeKind.BlockStatement,
                        body: [{
                            kind: NodeKind.ReturnStatement,
                            expression: {
                                kind: NodeKind.CallExpression,
                                callee: { kind: NodeKind.Identifier, name: "Vec2" },
                                args: [
                                    { kind: NodeKind.Identifier, name: "x" },
                                    { kind: NodeKind.Identifier, name: "y" }
                                ]
                            }
                        }]
                    }
                },
                {
                    kind: NodeKind.ClassMethodMember,
                    name: { kind: NodeKind.Identifier, name: "point" },
                    accessorKind: "set",
                    parameters: [{
                        kind: NodeKind.FunctionParameter,
                        name: { kind: NodeKind.Identifier, name: "newValue" },
                        typeAnnotation: { kind: NodeKind.Identifier, name: "Vec2" }
                    }],
                    body: {
                        kind: NodeKind.BlockStatement,
                        body: [
                            {
                                kind: NodeKind.ExprStatement,
                                expression: {
                                    kind: NodeKind.AssignmentExpression,
                                    operator: "=",
                                    left: {
                                        kind: NodeKind.Identifier,
                                        name: "x"
                                    },
                                    right: {
                                        kind: NodeKind.MemberExpression,
                                        object: { kind: NodeKind.Identifier, name: "newValue" },
                                        property: { kind: NodeKind.Identifier, name: "x" },
                                        computed: false
                                    }
                                }
                            },
                            {
                                kind: NodeKind.ExprStatement,
                                expression: {
                                    kind: NodeKind.AssignmentExpression,
                                    operator: "=",
                                    left: {
                                        kind: NodeKind.Identifier,
                                        name: "y"
                                    },
                                    right: {
                                        kind: NodeKind.MemberExpression,
                                        object: { kind: NodeKind.Identifier, name: "newValue" },
                                        property: { kind: NodeKind.Identifier, name: "y" },
                                        computed: false
                                    }
                                }
                            }
                        ]
                    }
                }
            ]
        });
    });

    it("parses consecutive minified function declarations in TypeScript mode", () => {
        const program = parseFile(
            tokenizeReader("function first(){}function second(){}"),
            { language: "typescript" }
        );

        expect(program.body).toHaveLength(2);
        expect(program.body[0]).toMatchObject({
            kind: NodeKind.FunctionStatement,
            name: { kind: NodeKind.Identifier, name: "first" }
        });
        expect(program.body[1]).toMatchObject({
            kind: NodeKind.FunctionStatement,
            name: { kind: NodeKind.Identifier, name: "second" }
        });
    });
});
