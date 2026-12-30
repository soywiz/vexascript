import { bindingName } from "./annotations";
import { namedInitializer } from "./class";
import { variableDelegateBackingName } from "./delegates";
import { emitListElement, type Emitter } from "./emitter";
import { Identifier, VarDeclarator, VarStatement } from "compiler/syntax/ast";

export function normalizeVarKind(kind: string): "let" | "var" | "const" {
  if (kind === "val") {
    return "const";
  }
  if (kind === "const" || kind === "var") {
    return kind;
  }
  return "let";
}

function emitVarDeclarator(e: Emitter, declarator: VarDeclarator): string {
  if (declarator.delegate && declarator.name instanceof Identifier) {
    return `${variableDelegateBackingName(declarator.name.name, e.jsNames)} = ${emitListElement(e, declarator.delegate)}`;
  }
  if (declarator.initializer) {
    return `${bindingName(e, declarator.name)} = ${namedInitializer(e, declarator.initializer, declarator.name instanceof Identifier ? declarator.name.name : undefined)}`;
  }
  return bindingName(e, declarator.name);
}

export function emitVarStatementBody(e: Emitter, statement: VarStatement): string {
  if (statement.declarations && statement.declarations.length > 0) {
    return statement.declarations.map((declaration) => emitVarDeclarator(e, declaration)).join(", ");
  }
  if (statement.initializer) {
    return `${bindingName(e, statement.name)} = ${namedInitializer(e, statement.initializer, statement.name instanceof Identifier ? statement.name.name : undefined)}`;
  }
  return bindingName(e, statement.name);
}

export function variableStatement(e: Emitter, statement: VarStatement): string {
  if (statement.declared) {
    return "";
  }
  if (statement.declarations && statement.declarations.some((declaration) => declaration.delegate)) {
    return statement.declarations.map((declaration) => {
      const kind = declaration.delegate ? "const" : normalizeVarKind(statement.declarationKind);
      return `${kind} ${emitVarDeclarator(e, declaration)};`;
    }).join("\n");
  }
  if (statement.delegate && statement.name instanceof Identifier) {
    return `const ${variableDelegateBackingName(statement.name.name, e.jsNames)} = ${emitListElement(e, statement.delegate)};`;
  }
  return `${normalizeVarKind(statement.declarationKind)} ${emitVarStatementBody(e, statement)};`;
}
