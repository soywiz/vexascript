import { ClassMethodMember, ClassStatement, FunctionStatement, type Node, type Statement } from "compiler/syntax/ast";
import type { Location } from "vscode-languageserver/node.js";
import { declarationDeclaresNode, type ResolveContext } from "./crossFileContext";
import { pathToUri } from "./importFixes";
import { findBestMatchAtPosition } from "./nodeSearch";
import { nodeRange } from "./ranges";

function operatorDeclarationIncludes(statement: Statement, name: Node): boolean {
  return declarationDeclaresNode(statement, name) ||
    (statement instanceof ClassStatement && statement.members.some(
      (member) => member instanceof ClassMethodMember && member.name === name
    ));
}

export function resolveImportedOperatorDefinition(context: ResolveContext, name: Node): Location | null {
  const range = nodeRange(name);
  if (!range) return null;
  const externalLocations = context.session.externalDeclarationLocations;
  if (externalLocations) {
    for (const [statement, origin] of externalLocations) {
      if (operatorDeclarationIncludes(statement, name)) {
        return { uri: pathToUri(origin.filePath), range };
      }
    }
  }
  const importedSymbols = context.session.importedSymbols;
  if (importedSymbols) {
    for (const imported of importedSymbols.values()) {
      const origin = imported.declarationOrigin;
      if (origin && operatorDeclarationIncludes(origin.statement, name)) {
        return { uri: pathToUri(origin.filePath), range };
      }
    }
  }
  return null;
}

export function operatorLocation(context: ResolveContext, name: Node): Location | null {
  const range = nodeRange(name);
  return resolveImportedOperatorDefinition(context, name) ?? (range && { uri: context.uri, range });
}

export function operatorTargetAt(context: ResolveContext) {
  const { ast, analysis } = context.session;
  if (!ast || !analysis) return null;
  const use = analysis.getOperatorSymbolAt(context.line, context.character);
  if (use) {
    const target = operatorLocation(context, use.symbol.node);
    return target && { target, name: use.symbol.name };
  }
  // The unary and binary forms can share a name, but never a declaration range.
  return findBestMatchAtPosition(ast, context, node => {
    if (!(node instanceof ClassMethodMember || node instanceof FunctionStatement) || !node.operator) return null;
    const range = nodeRange(node.name);
    return range && { range, build: () => ({ target: { uri: context.uri, range }, name: node.name.name }) };
  });
}
