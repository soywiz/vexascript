import { CallExpression, ClassMethodMember, FunctionStatement, Identifier } from "compiler/syntax/ast";
import type { Node, Program } from "compiler/syntax/ast";
import {
  type CallHierarchyIncomingCall,
  type CallHierarchyItem,
  type CallHierarchyOutgoingCall,
  type Position,
  type Range
} from "vscode-languageserver/node.js";
import { walkAst } from "compiler/syntax/traversal";
import { comparePosition, containsPosition, nodeRange } from "./ranges";

interface HierarchyDeclaration {
  item: CallHierarchyItem;
  node: Node;
}

const FUNCTION_KIND = 12;

function hierarchyDeclarations(ast: Program, uri: string): HierarchyDeclaration[] {
  const declarations: HierarchyDeclaration[] = [];
  walkAst(ast, (node) => {
    if (!(node instanceof FunctionStatement) && !(node instanceof ClassMethodMember)) return;
    if (!(node.name instanceof Identifier) || !node.name.name) return;
    const selectionRange = nodeRange(node.name);
    const range = nodeRange(node);
    if (!selectionRange || !range) return;
    const item: CallHierarchyItem = { name: node.name.name, kind: FUNCTION_KIND, uri, range, selectionRange };
    declarations.push({ item, node });
  });
  return declarations;
}

export function prepareCallHierarchy(ast: Program, uri: string, point: Position): CallHierarchyItem[] | null {
  const declaration = hierarchyDeclarations(ast, uri).find(({ item }) => containsPosition(item.range, point));
  return declaration ? [declaration.item] : null;
}

export function createIncomingCalls(ast: Program, uri: string, item: CallHierarchyItem): CallHierarchyIncomingCall[] {
  const calls: CallHierarchyIncomingCall[] = [];
  for (const declaration of hierarchyDeclarations(ast, uri)) {
    const fromRanges: Range[] = [];
    visitCalls(declaration.node, (name, range) => {
      if (name === item.name) fromRanges.push(range);
    });
    if (fromRanges.length) calls.push({ from: declaration.item, fromRanges });
  }
  return calls;
}

export function createOutgoingCalls(ast: Program, uri: string, item: CallHierarchyItem): CallHierarchyOutgoingCall[] {
  const calls: CallHierarchyOutgoingCall[] = [];
  const declarations = hierarchyDeclarations(ast, uri);
  const source = declarations.find(({ item: candidate }) =>
    candidate.name === item.name &&
    comparePosition(candidate.range.start, item.range.start) === 0 &&
    comparePosition(candidate.range.end, item.range.end) === 0
  );
  if (!source) return calls;
  visitCalls(source.node, (name, range) => {
    const target = declarations.find(({ item }) => item.name === name);
    if (target) calls.push({ to: target.item, fromRanges: [range] });
  });
  return calls;
}

function visitCalls(node: Node, visit: (name: string, range: Range) => void): void {
  walkAst(node, (candidate) => {
    if (!(candidate instanceof CallExpression)) return;
    const callee = candidate.callee;
    if (!(callee instanceof Identifier) || !callee.name) return;
    const range = nodeRange(callee);
    if (range) visit(callee.name, range);
  });
}
