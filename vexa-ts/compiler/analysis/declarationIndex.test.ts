import { describe, expect, it } from "../test/expect";
import { BlockStatement, Identifier, InterfaceStatement, NamespaceStatement } from "../ast/ast";
import { bindingIdentifiers } from "../ast/bindingPatterns";
import { parseSource } from "../pipeline/parse";
import dedent from "compiler/utils/dedent";
import { declarationIndexForStatements, ExternalDeclarationIndex } from "./declarationIndex";

describe("declarationIndex", () => {
  it("indexes top-level declarations in one pass and caches by statement array", () => {
    const source = dedent`
      annotation JsName(val name: string)
      export interface TopLevel { value: string }
      export class Box {}
      export type Alias = string
      export enum Direction { Up }
      export const answer = 42
    `;
    const ast = parseSource(source, { language: "typescript" }).ast;
    if (!ast) {
      throw new Error("Expected AST");
    }

    const first = declarationIndexForStatements(ast.body);
    const second = declarationIndexForStatements(ast.body);

    expect(second).toBe(first);
    expect(first.annotations.map((statement) => statement.name.name)).toEqual(["JsName"]);
    expect(first.interfaces.map((statement) => statement.name.name)).toEqual(["TopLevel"]);
    expect(first.namespaces).toHaveLength(0);
    expect(first.functions).toHaveLength(0);
    expect(first.classes.map((statement) => statement.name.name)).toEqual(["Box"]);
    expect(first.typeAliases.map((statement) => statement.name.name)).toEqual(["Alias"]);
    expect(first.enums.map((statement) => statement.name.name)).toEqual(["Direction"]);
    expect(first.vars.flatMap((statement) => [...bindingIdentifiers(statement.name)].map((identifier) => identifier.name))).toEqual(["answer"]);
    expect(first.nestedNamespaceDeclarations).toHaveLength(0);
  });
});

describe("ExternalDeclarationIndex", () => {
  function paths(entries: [NamespaceStatement, string][]) {
    return new Map(entries.map(([statement, filePath], order) => [statement, { filePath, order }]));
  }

  it("finds the last owner of a shared node without scanning unrelated declarations", () => {
    const member = new InterfaceStatement(new Identifier("Inner"), []);
    const first = new NamespaceStatement("namespace", new BlockStatement([member]));
    const last = new NamespaceStatement("namespace", new BlockStatement([member]));
    const index = new ExternalDeclarationIndex();
    index.add(last);
    index.add(first);
    const locations = paths([[first, "first.d.ts"], [last, "last.d.ts"]]);
    let scans = 0;
    locations[Symbol.iterator] = () => {
      scans++;
      return locations.entries();
    };
    expect(index.filePath(member.name, locations)).toBe("last.d.ts");
    expect(scans).toBe(0);
  });

  it("keeps each checker's visibility and file precedence for shared nodes", () => {
    const member = new InterfaceStatement(new Identifier("Inner"), []);
    const original = new NamespaceStatement("namespace", new BlockStatement([member]));
    const alias = new NamespaceStatement("namespace", new BlockStatement([member]));
    const index = new ExternalDeclarationIndex();
    index.add(original);
    index.add(alias);

    expect(index.contains(member.name, new Set([original]))).toBe(true);
    expect(index.contains(member.name, new Set([alias]))).toBe(true);
    expect(index.contains(original, new Set([alias]))).toBe(false);
    expect(index.filePath(member.name, paths([[original, "original.d.ts"]]))).toBe("original.d.ts");
    expect(index.filePath(member.name, paths([[alias, "alias.d.ts"], [original, "original.d.ts"]]))).toBe("original.d.ts");
    expect(index.filePath(member.name, paths([[original, "original.d.ts"], [alias, "alias.d.ts"]]))).toBe("alias.d.ts");
  });
});
