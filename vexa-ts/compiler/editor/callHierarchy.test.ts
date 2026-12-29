import { describe, expect, it } from "../test/expect";
import { parseFile } from "compiler/syntax/parser";
import { tokenizeReader } from "compiler/lexer/tokenizer";
import { prepareCallHierarchy, createIncomingCalls, createOutgoingCalls } from "./callHierarchy";
import { readParitySource } from "../test/parityProtocol";

const parse = (source: string) => parseFile(tokenizeReader(source, { jsx: true }));

describe("LSP call hierarchy", () => {
  it("builds same-document call hierarchy", async () => {
    const ast = parse(await readParitySource("document-features/call-hierarchy.input"));
    const target = prepareCallHierarchy(ast, "file:///test.vx", { line: 0, character: 5 })![0]!;
    const caller = prepareCallHierarchy(ast, "file:///test.vx", { line: 1, character: 5 })![0]!;
    expect(createOutgoingCalls(ast, "file:///test.vx", caller)[0]?.to.name).toBe("target");
    expect(createIncomingCalls(ast, "file:///test.vx", target)[0]?.from.name).toBe("caller");
  });

  it("groups incoming calls by caller and keeps each outgoing call site", async () => {
    const ast = parse(await readParitySource("document-features/repeated-calls.input"));
    const uri = "file:///test.vx";
    const target = prepareCallHierarchy(ast, uri, { line: 0, character: 5 })![0]!;
    const incoming = createIncomingCalls(ast, uri, target);
    expect(incoming.map(call => [call.from.name, call.fromRanges.length])).toEqual([["first", 2], ["second", 1]]);
    const outgoing = createOutgoingCalls(ast, uri, incoming[0]!.from);
    expect(outgoing.map(call => call.to)).toEqual([target, target]);
    expect(outgoing.flatMap(call => call.fromRanges)).toEqual(incoming[0]!.fromRanges);
  });
});
