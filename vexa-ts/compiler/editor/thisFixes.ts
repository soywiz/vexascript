import { Identifier, MemberExpression } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type { Analysis } from "compiler/analysis/Analysis";
import type { AnalysisSymbol } from "compiler/analysis/model";
import { walkAst } from "compiler/syntax/traversal";

import type { CodeAction } from "vscode-languageserver/node.js";
import { CodeActionKind } from "./codeActionKinds";
import { findBestMatchAtPosition } from "./nodeSearch";
import { nodeRange, rangeSize, type Position } from "./ranges";

interface ImplicitReceiverTarget {
  identifier: Identifier;
  symbol: AnalysisSymbol;
}

interface ThisMemberTarget {
  member: MemberExpression;
  property: Identifier;
}

function symbolAtIdentifier(analysis: Analysis, identifier: Identifier): AnalysisSymbol | null {
  const start = identifier.firstToken?.range.start;
  if (!start) {
    return null;
  }
  return analysis.getSymbolAt(start.line, start.column)?.symbol ?? null;
}

function findImplicitReceiverIdentifierAtPosition(
  ast: Program,
  analysis: Analysis,
  position: Position
): ImplicitReceiverTarget | null {
  const qualifiedMembers = new Set<Identifier>();
  walkAst(ast, (node) => {
    if (node instanceof MemberExpression && !node.computed && node.property instanceof Identifier) {
      qualifiedMembers.add(node.property);
    }
  });
  return findBestMatchAtPosition(ast, position, (node) => {
    if (!(node instanceof Identifier) || qualifiedMembers.has(node)) {
      return null;
    }

    const identifier = node as Identifier;
    const range = nodeRange(identifier);
    if (!range) {
      return null;
    }
    return {
      range,
      build: () => {
        const symbol = symbolAtIdentifier(analysis, identifier);
        if (
          !symbol ||
          symbol.node === identifier ||
          symbol.implicitReceiver !== true ||
          symbol.implicitReceiverClassName
        ) {
          return null;
        }
        return { identifier, symbol };
      }
    };
  });
}

function findThisMemberAtPosition(
  ast: Program,
  position: Position
): ThisMemberTarget | null {
  return findBestMatchAtPosition(ast, position, (node) => {
    if (!(node instanceof MemberExpression)) {
      return null;
    }

    const member = node as MemberExpression;
    if (
      member.computed ||
      !(member.object instanceof Identifier) ||
      (member.object as Identifier).name !== "this" ||
      !(member.property instanceof Identifier)
    ) {
      return null;
    }

    const property = member.property as Identifier;
    const propertyRange = nodeRange(property);
    const memberRange = nodeRange(member);
    if (!propertyRange || !memberRange) {
      return null;
    }

    return {
      range: propertyRange,
      size: rangeSize(memberRange),
      build: () => ({ member, property })
    };
  });
}

function canRemoveThisQualifier(analysis: Analysis, property: Identifier): boolean {
  const start = property.firstToken?.range.start;
  if (!start) {
    return false;
  }

  let hasImplicitReceiverMatch = false;
  for (const visible of analysis.getVisibleSymbolsAt(start.line, start.column)) {
    if (visible.name !== property.name) {
      continue;
    }
    if (visible.implicitReceiver === true && !visible.implicitReceiverClassName) {
      hasImplicitReceiverMatch = true;
      continue;
    }
    return false;
  }

  return hasImplicitReceiverMatch;
}

export function createThisCodeActions(params: {
  uri: string;
  ast: Program | null;
  analysis?: Analysis | null;
  position: Position;
}): CodeAction[] {
  const { uri, ast, analysis, position } = params;
  if (!ast || !analysis) {
    return [];
  }

  const actions: CodeAction[] = [];

  const thisMember = findThisMemberAtPosition(ast, position);
  if (thisMember && canRemoveThisQualifier(analysis, thisMember.property)) {
    const objectStart = thisMember.member.object.firstToken?.range.start;
    const propertyStart = thisMember.property.firstToken?.range.start;
    if (objectStart && propertyStart) {
      actions.push({
        title: `Remove 'this.' from '${thisMember.property.name}'`,
        kind: CodeActionKind.QuickFix,
        edit: {
          changes: {
            [uri]: [
              {
                range: {
                  start: { line: objectStart.line, character: objectStart.column },
                  end: { line: propertyStart.line, character: propertyStart.column }
                },
                newText: ""
              }
            ]
          }
        }
      });
    }
  }

  const implicitReceiver = findImplicitReceiverIdentifierAtPosition(ast, analysis, position);
  if (implicitReceiver) {
    const start = implicitReceiver.identifier.firstToken?.range.start;
    if (start) {
      actions.push({
        title: `Add 'this.' to '${implicitReceiver.identifier.name}'`,
        kind: CodeActionKind.QuickFix,
        edit: {
          changes: {
            [uri]: [
              {
                range: {
                  start: { line: start.line, character: start.column },
                  end: { line: start.line, character: start.column }
                },
                newText: "this."
              }
            ]
          }
        }
      });
    }
  }

  return actions;
}
