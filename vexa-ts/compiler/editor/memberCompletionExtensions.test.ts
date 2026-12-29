import { describe, expect, it, join, mkdtemp, pathToFileURL, tmpdir, writeFile } from "../test/expect";
import { collectAvailableExtensionMembers } from "./memberCompletionExtensionMembers";
import { parseFile } from "compiler/syntax/parser";
import { tokenizeReader } from "compiler/lexer/tokenizer";
import type { FunctionStatement, VarStatement } from "compiler/syntax/ast";
import { createAnalysisSession } from "./analysisSession";
import {
  extensionBindingNames,
  extensionReceiverMatches,
  inferExtensionReturnTypeName
} from "./memberCompletionExtensions";

describe("memberCompletionExtensions", () => {
  it("does not force project analysis for imports without matching extensions", async () => {
    const root = await mkdtemp(join(tmpdir(), "vexa-extension-candidates-"));
    const imported = "export const total = 3";
    await writeFile(join(root, "lib.vx"), imported);
    const ast = parseFile(tokenizeReader('import { total } from "./lib.vx"'));
    let checks = 0;
    const items = await collectAvailableExtensionMembers(ast, "Box", {
      uri: pathToFileURL(join(root, "main.vx")).toString(),
      getSessionForFilePath: async () => ({
        ast: parseFile(tokenizeReader(imported)),
        get analysis() { checks++; return null; }
      })
    });
    expect(items).toEqual([]);
    expect(checks).toBe(0);
  });

  it("matches extension receivers against normalized and array-shaped type names", () => {
    expect(extensionReceiverMatches("Point", "Point")).toBe(true);
    expect(extensionReceiverMatches("number", "int")).toBe(true);
    expect(extensionReceiverMatches("Array", "int[]")).toBe(true);
    expect(extensionReceiverMatches("Point", "Other")).toBe(false);
  });

  it("collects binding names from direct and declarator-based extension properties", () => {
    const singleAst = parseFile(tokenizeReader("val number.length: int => 1\n"));
    const declaratorAst = parseFile(tokenizeReader("val left = 1, right = 2\n"));

    expect(extensionBindingNames(singleAst.body[0] as VarStatement)).toEqual(["length"]);
    expect(extensionBindingNames(declaratorAst.body[0] as VarStatement)).toEqual(["left", "right"]);
  });

  it("infers extension return types from annotations, analysis, constructors, and functions", () => {
    const typedSession = createAnalysisSession("val number.size: int => 1\n");
    const typedStatement = typedSession.ast!.body[0] as VarStatement;

    const inferredSession = createAnalysisSession("val number.size => 1\n");
    const inferredStatement = inferredSession.ast!.body[0] as VarStatement;

    const constructedSession = createAnalysisSession("class Box\nval number.box => new Box()\n");
    const constructedStatement = constructedSession.ast!.body[1] as VarStatement;

    const functionAst = parseFile(tokenizeReader("fun number.label(): string => \"ok\"\n"));
    const functionStatement = functionAst.body[0] as FunctionStatement;

    expect(inferExtensionReturnTypeName(typedStatement, typedSession.analysis!)).toBe("int");
    expect(inferExtensionReturnTypeName(inferredStatement, inferredSession.analysis!)).toBe("number");
    expect(inferExtensionReturnTypeName(constructedStatement, constructedSession.analysis!)).toBe("Box");
    expect(inferExtensionReturnTypeName(functionStatement, null)).toBe("string");
  });
});
