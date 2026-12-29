import { describe, expect, it } from "../test/expect";
import {
  findMatchingTypeDelimiter,
  findTopLevelTypeCharacter,
  looksLikeFunctionTypeAnnotation,
  parseConditionalTypeText,
  parseMappedTypeMemberText,
  parseAssertionTypePredicateText,
  parseReadonlyContainerTypeText,
  parseObjectTypeAnnotation,
  parseTypeNameShape,
  parseFunctionTypeAnnotation,
  splitArraySuffixTypeName,
  splitIndexedAccessTypeName,
  splitOptionalTypeSuffix,
  substituteTypeNameText,
  splitTopLevelDelimitedTypeText,
  splitTopLevelTypeText,
  splitTypeArgumentText
} from "./typeNames";

describe("type-name text structure", () => {
  it("splits only delimiters at the top structural level", () => {
    expect(splitTopLevelTypeText('{ value: string | int } | null', "|")).toEqual([
      "{ value: string | int }",
      "null"
    ]);
    expect(splitTypeArgumentText('string, { value: int, nested: [string, int] }')).toEqual([
      "string",
      "{ value: int, nested: [string, int] }"
    ]);
    expect(splitTopLevelDelimitedTypeText('left: { value: string; count: int }; right: boolean', new Set([";"]))).toEqual([
      "left: { value: string; count: int }",
      "right: boolean"
    ]);
  });

  it("does not treat function arrows as generic closing delimiters", () => {
    const typeText = 'Outer<{ first: () => string, second: () => string }, "left" | "right">';
    expect(splitTopLevelTypeText(typeText, "|")).toEqual([typeText]);
  });

  it("does not expose mutable cached type-text results", () => {
    const parts = splitTopLevelTypeText("string | int", "|");
    parts.push("boolean");
    expect(splitTopLevelTypeText("string | int", "|")).toEqual(["string", "int"]);

    const shape = parseTypeNameShape("Map<string, int>[]");
    expect(parseTypeNameShape("Map<string, int>[]")).toBe(shape);
    expect(shape).toEqual({
      baseName: "Map",
      typeArguments: ["string", "int"],
      arrayDepth: 1,
    });

    const conditional = parseConditionalTypeText("T extends string ? number : boolean")!;
    expect(parseConditionalTypeText("T extends string ? number : boolean")).toBe(conditional);
    expect(conditional.trueTypeText).toBe("number");

    const nestedConditional = parseConditionalTypeText(
      "T extends infer R ? R extends string ? number : boolean : never"
    )!;
    expect(nestedConditional.trueTypeText).toBe("R extends string ? number : boolean");
    expect(nestedConditional.falseTypeText).toBe("never");
  });

  it("finds top-level characters and matching delimiters while ignoring quoted text", () => {
    expect(findTopLevelTypeCharacter('{ value: "a:b" }: Result', ":")).toBe(16);
    expect(findMatchingTypeDelimiter('(value: "not )") => string', 0, "(", ")")).toBe(15);
  });

  it("splits optional type suffixes only when the trailing '?' is top-level", () => {
    expect(splitOptionalTypeSuffix("string?")).toEqual({ typeName: "string", optional: true });
    expect(splitOptionalTypeSuffix("(() => void)?")).toEqual({ typeName: "(() => void)", optional: true });
    expect(splitOptionalTypeSuffix("T extends U ? X : Y")).toEqual({ typeName: "T extends U ? X : Y", optional: false });
    expect(splitOptionalTypeSuffix("[EventTarget?]")).toEqual({ typeName: "[EventTarget?]", optional: false });
  });
});

describe("parseFunctionTypeAnnotation", () => {
  it("parses VexaScript receiver function types", () => {
    expect(parseFunctionTypeAnnotation("T.() => void")).toEqual({
      receiverTypeName: "T",
      parameters: [],
      returnTypeName: "void"
    });
    expect(parseFunctionTypeAnnotation("Point.(scale: number) => Point")).toEqual({
      receiverTypeName: "Point",
      parameters: [{ name: "scale", typeName: "number" }],
      returnTypeName: "Point"
    });
    expect(parseFunctionTypeAnnotation("(A, B) -> void")).toEqual({
      parameters: [
        { name: "arg1", typeName: "A" },
        { name: "arg2", typeName: "B" }
      ],
      returnTypeName: "void"
    });
  });

  it("parses a simple function type with named parameters", () => {
    const result = parseFunctionTypeAnnotation("(x: string, y: number) => boolean");
    expect(result).toEqual({
      parameters: [
        { name: "x", typeName: "string" },
        { name: "y", typeName: "number" }
      ],
      returnTypeName: "boolean"
    });
  });

  it("omits a leading TypeScript this parameter", () => {
    expect(parseFunctionTypeAnnotation("(this: Context, value: string) => boolean")).toEqual({
      parameters: [{ name: "value", typeName: "string" }],
      returnTypeName: "boolean"
    });
  });

  it("parses a function type with no parameters", () => {
    const result = parseFunctionTypeAnnotation("() => void");
    expect(result).toEqual({ parameters: [], returnTypeName: "void" });
  });

  it("assigns generated names for untyped positional parameters", () => {
    const result = parseFunctionTypeAnnotation("(string, number) => void");
    expect(result?.parameters[0]?.name).toBe("arg1");
    expect(result?.parameters[0]?.typeName).toBe("string");
  });

  it("parses optional parameters", () => {
    const result = parseFunctionTypeAnnotation("(x?: string) => void");
    expect(result?.parameters[0]?.optional).toBe(true);
  });

  it("parses rest parameters", () => {
    const result = parseFunctionTypeAnnotation("(...args: string[]) => void");
    expect(result?.parameters[0]?.rest).toBe(true);
    expect(result?.parameters[0]?.typeName).toBe("string[]");
  });

  it("parses abstract constructor signatures", () => {
    const result = parseFunctionTypeAnnotation("abstract new (name: string, age: number) => User");
    expect(result).toEqual({
      parameters: [
        { name: "name", typeName: "string" },
        { name: "age", typeName: "number" }
      ],
      returnTypeName: "User",
      constructor: true
    });
  });

  it("preserves TypeScript assertion return types", () => {
    const result = parseFunctionTypeAnnotation("(value: unknown) => asserts value is string");
    expect(result).toEqual({
      parameters: [
        { name: "value", typeName: "unknown" }
      ],
      returnTypeName: "asserts value is string"
    });
  });

  it("parses compact generic constraints from imported declaration text", () => {
    const result = parseFunctionTypeAnnotation("<TextendsZodRawShape>(shape: T) => ZodObject<T>");
    expect(result).toEqual({
      parameters: [
        { name: "shape", typeName: "T" }
      ],
      returnTypeName: "ZodObject<T>",
      typeParameters: ["T"],
      typeParameterConstraints: {
        T: "ZodRawShape"
      }
    });
  });

  it("returns null for a non-function type text", () => {
    expect(parseFunctionTypeAnnotation("string")).toBeNull();
    expect(parseFunctionTypeAnnotation("{ x: number }")).toBeNull();
  });
});

describe("parseAssertionTypePredicateText", () => {
  it("parses a typed assertion predicate", () => {
    expect(parseAssertionTypePredicateText("asserts value is string")).toEqual({
      targetText: "value",
      assertedTypeText: "string"
    });
  });

  it("parses a bare truthy assertion predicate", () => {
    expect(parseAssertionTypePredicateText("asserts value")).toEqual({
      targetText: "value"
    });
  });

  it("returns null for non-assertion text", () => {
    expect(parseAssertionTypePredicateText("string")).toBeNull();
  });
});

describe("parseObjectTypeAnnotation", () => {
  it("parses a simple object type", () => {
    const result = parseObjectTypeAnnotation("{ name: string; age: number }");
    expect(result).toEqual([
      { name: "name", typeName: "string" },
      { name: "age", typeName: "number" }
    ]);
  });

  it("returns an empty array for an empty object type", () => {
    expect(parseObjectTypeAnnotation("{}")).toEqual([]);
  });

  it("parses optional properties", () => {
    const result = parseObjectTypeAnnotation("{ x?: number }");
    expect(result?.[0]?.optional).toBe(true);
    expect(result?.[0]?.name).toBe("x");
  });

  it("preserves readonly on property members", () => {
    const result = parseObjectTypeAnnotation("{ readonly x: string }");
    expect(result?.[0]?.name).toBe("x");
    expect(result?.[0]?.readonly).toBe(true);
  });

  it("returns null for a non-object type text", () => {
    expect(parseObjectTypeAnnotation("string")).toBeNull();
    expect(parseObjectTypeAnnotation("(x: string) => void")).toBeNull();
    expect(parseObjectTypeAnnotation("{ name: string } & { age: number }")).toBeNull();
  });

  it("parses a constructor signature", () => {
    const result = parseObjectTypeAnnotation("{ new(x: string): MyClass }");
    expect(result?.[0]?.name).toBe("constructor");
  });

  it("parses a constructor signature with whitespace after new", () => {
    const result = parseObjectTypeAnnotation("{ new (x: string): MyClass }");
    expect(result?.[0]).toEqual({
      name: "constructor",
      typeName: "(x: string) => MyClass"
    });
  });

  it("distinguishes generic and non-generic call signatures from properties", () => {
    expect(parseObjectTypeAnnotation("{ <T>(value: T): Box<T>; (value: string): string; <T>(): <U = []>(value: T): Box<U>; label: string }"))
      .toEqual([
        { name: "", typeName: "<T>(value: T) => Box<T>", callSignature: true },
        { name: "", typeName: "(value: string) => string", callSignature: true },
        { name: "", typeName: "<T>() => <U = []>(value: T) => Box<U>", callSignature: true },
        { name: "label", typeName: "string" }
      ]);
  });
});

describe("looksLikeFunctionTypeAnnotation", () => {
  it("returns true when the text has a top-level function arrow", () => {
    expect(looksLikeFunctionTypeAnnotation("(x: string) => void")).toBe(true);
  });

  it("ignores function arrows nested inside generic arguments", () => {
    expect(looksLikeFunctionTypeAnnotation("Decorate<Record<{ handler: (value: string) => number }>>"))
      .toBe(false);
  });

  it("returns false when the text has no function arrow", () => {
    expect(looksLikeFunctionTypeAnnotation("string")).toBe(false);
    expect(looksLikeFunctionTypeAnnotation("{ x: number }")).toBe(false);
  });
});

describe("splitArraySuffixTypeName", () => {
  it("strips a single [] suffix", () => {
    expect(splitArraySuffixTypeName("string[]")).toEqual({ elementTypeName: "string", arrayDepth: 1 });
  });

  it("strips multiple [] suffixes", () => {
    expect(splitArraySuffixTypeName("number[][]")).toEqual({ elementTypeName: "number", arrayDepth: 2 });
  });

  it("returns null when there is no [] suffix", () => {
    expect(splitArraySuffixTypeName("string")).toBeNull();
  });

  it("returns null for an empty element name", () => {
    expect(splitArraySuffixTypeName("[]")).toBeNull();
  });

  it("handles generic types with array suffix", () => {
    expect(splitArraySuffixTypeName("Array<string>[]")).toEqual({ elementTypeName: "Array<string>", arrayDepth: 1 });
  });

  it("handles tuple types with array suffix", () => {
    expect(splitArraySuffixTypeName("[int, number, Animation][]")).toEqual({
      elementTypeName: "[int, number, Animation]",
      arrayDepth: 1
    });
  });
});

describe("splitIndexedAccessTypeName", () => {
  it("splits a simple T[K] form", () => {
    expect(splitIndexedAccessTypeName("Record[string]")).toEqual({
      objectTypeName: "Record",
      indexTypeName: "string",
    });
  });

  it("handles generics in the object type", () => {
    expect(splitIndexedAccessTypeName("Map<string, int>[string]")).toEqual({
      objectTypeName: "Map<string, int>",
      indexTypeName: "string",
    });
  });

  it("returns null when there is no ] at the end", () => {
    expect(splitIndexedAccessTypeName("string")).toBeNull();
  });

  it("returns null for array types (empty object part)", () => {
    expect(splitIndexedAccessTypeName("[]")).toBeNull();
  });

  it("returns null when the index part is empty", () => {
    expect(splitIndexedAccessTypeName("T[]")).toBeNull();
  });
});

describe("substituteTypeNameText", () => {
  it("substitutes type parameters nested inside function and union type text", () => {
    const substitutions = new Map<string, string>([
      ["P", "{}"],
      ["S", "{ time: number }"]
    ]);

    expect(substituteTypeNameText(
      "((prevState: Readonly<S>, props: Readonly<P>) => Pick<S, K> | Partial<S> | null) | (Pick<S, K> | Partial<S> | null)",
      substitutions
    )).toBe(
      "((prevState: Readonly<{ time: number }>, props: Readonly<{}>) => Pick<{ time: number }, K> | Partial<{ time: number }> | null) | (Pick<{ time: number }, K> | Partial<{ time: number }> | null)"
    );
  });

  it("substitutes caller type names once and preserves callback punctuation", () => {
    const substitutions = new Map<string, string>([["A", "B"], ["B", "number"]]);
    expect(substituteTypeNameText("Pair<A, B>[]", substitutions)).toBe("Pair<B, number>[]");
    expect(substituteTypeNameText("(arg: Box<A>,arg2: Box<B>) => Promise<B>", substitutions))
      .toBe("(arg: Box<B>,arg2: Box<number>) => Promise<number>");
    expect(substituteTypeNameText('{ result: { }, label: "{  }" }', substitutions))
      .toBe('{ result: {}, label: "{  }" }');
  });

  it("does not rewrite parameter labels while substituting their type annotations", () => {
    const substitutions = new Map<string, string>([["T", "string"]]);

    expect(substituteTypeNameText("{ T?: T, map: (T: T) => T }", substitutions))
      .toBe("{ T?: string, map: (T: string) => string }");
    expect(substituteTypeNameText("K extends string ? T : K", substitutions))
      .toBe("K extends string ? string : K");
    expect(substituteTypeNameText("(value: T, next?: T) => T", substitutions)).toBe(
      "(value: string, next?: string) => string"
    );
  });

  it("classifies identifier and whitespace characters without rewriting qualified names or literals", () => {
    const substitutions = new Map<string, string>([
      ["T", "Result"],
      ["$Value", "string"],
      ["_Value", "number"]
    ]);

    expect(substituteTypeNameText(
      "{\u00a0label\u00a0:\u00a0T; qualified: namespace.T; literal: 'T'; first: $Value; second: _Value }",
      substitutions
    )).toBe(
      "{\u00a0label\u00a0:\u00a0Result; qualified: namespace.T; literal: 'T'; first: string; second: number }"
    );
  });
});

describe("parseReadonlyContainerTypeText", () => {
  it("parses readonly array shorthand", () => {
    expect(parseReadonlyContainerTypeText("readonly string[]")).toEqual({
      kind: "array",
      elementTypeText: "string"
    });
  });

  it("parses readonly tuple shorthand", () => {
    expect(parseReadonlyContainerTypeText("readonly [name: string, count: number]")).toEqual({
      kind: "tuple",
      tupleElementTypeTexts: ["string", "number"]
    });
  });

  it("parses readonly tuple shorthand without whitespace before the tuple", () => {
    expect(parseReadonlyContainerTypeText("readonly[ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]")).toEqual({
      kind: "tuple",
      tupleElementTypeTexts: ["ZodTypeAny", "ZodTypeAny", "ZodTypeAny[]"],
      tupleRestIndex: 2
    });
  });

  it("accepts JavaScript whitespace but rejects identifier prefixes", () => {
    expect(parseReadonlyContainerTypeText("readonly\u00a0string[]")).toEqual({
      kind: "array",
      elementTypeText: "string"
    });
    expect(parseReadonlyContainerTypeText("readonlyValue[]")).toBeNull();
  });

  it("returns null for non-readonly containers", () => {
    expect(parseReadonlyContainerTypeText("string[]")).toBeNull();
  });
});

describe("parseMappedTypeMemberText", () => {
  it("parses mapped members with key remapping and modifiers", () => {
    expect(parseMappedTypeMemberText('[K in keyof T as `label_${K}`]-?: T[K]')).toEqual({
      keyParameterName: "K",
      keySourceText: "keyof T",
      keyRemapText: "`label_${K}`",
      optionalModifier: "-?",
      valueTypeText: "T[K]"
    });
  });

  it("parses readonly mapped members", () => {
    expect(parseMappedTypeMemberText('-readonly [K in keyof T as Exclude<K, "skip">]: T[K]')).toEqual({
      readonlyModifier: "-readonly",
      keyParameterName: "K",
      keySourceText: "keyof T",
      keyRemapText: 'Exclude<K, "skip">',
      valueTypeText: "T[K]"
    });
  });
});
