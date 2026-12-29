import { ArrowFunctionExpression, CallExpression, NewExpression } from "compiler/syntax/ast";
import type { Expr, Node, Program } from "compiler/syntax/ast";

import { type CodeAction, type TextEdit } from "vscode-languageserver/node.js";
import { CodeActionKind } from "./codeActionKinds";
import { findBestMatchAtPosition } from "./nodeSearch";
import { nodeRange, offsetToPosition, tokenEndPosition, tokenStartPosition, type Position } from "./ranges";

interface RangedToken {
  value?: string;
  range: {
    start: { line: number; column: number; offset: number };
    end: { line: number; column: number; offset: number };
  };
}

interface TrailingLambdaCandidate {
  call: CallExpression | NewExpression;
  args: Expr[];
  closeParen: RangedToken;
  lambda: ArrowFunctionExpression;
}

function isBraceLambda(node: Node | undefined): node is ArrowFunctionExpression {
  if (!node || !(node instanceof ArrowFunctionExpression)) {
    return false;
  }
  const firstToken = (node as { firstToken?: RangedToken }).firstToken;
  return firstToken?.value === "{";
}

/**
 * A call (or `new` expression) qualifies for the "trailing lambda" fix when its
 * last argument is a brace lambda that is still written *inside* the call
 * parentheses. The parser represents `foo(a, { x -> ... })` and the equivalent
 * trailing form `foo(a) { x -> ... }` with the same AST, so we distinguish them
 * by checking that the node still ends on a `)` (the closing parenthesis sits
 * after the lambda) rather than on the lambda's closing `}`.
 */
function trailingLambdaCandidate(node: Node): TrailingLambdaCandidate | null {
  if (!(node instanceof CallExpression) && !(node instanceof NewExpression)) return null;
  const call = node as CallExpression | NewExpression;
  const args = call.args;
  if (!args || args.length === 0) return null;
  const lambda = args[args.length - 1];
  const closeParen = call.lastToken;
  if (!isBraceLambda(lambda) || !closeParen || closeParen.value !== ")") return null;
  return { call, args, closeParen, lambda };
}

function calleeSearchStartOffset(call: CallExpression | NewExpression): number | null {
  const callee = call.callee;
  let offset = callee.lastToken?.range.end.offset ?? null;
  const typeArguments = call.typeArguments;
  if (typeArguments && typeArguments.length > 0) {
    const lastTypeArg = typeArguments[typeArguments.length - 1] as { lastToken?: RangedToken };
    const typeArgEnd = lastTypeArg.lastToken?.range.end.offset;
    if (typeArgEnd !== undefined && (offset === null || typeArgEnd > offset)) {
      offset = typeArgEnd;
    }
  }
  return offset;
}

export function createTrailingLambdaCodeActions(params: {
  uri: string;
  ast: Program | null;
  text: string;
  position: Position;
}): CodeAction[] {
  const { uri, ast, text, position } = params;
  if (!ast) {
    return [];
  }

  const candidate = findBestMatchAtPosition<TrailingLambdaCandidate>(ast, position, (node) => {
    const candidate = trailingLambdaCandidate(node);
    if (!candidate) return null;
    const range = nodeRange(node);
    return range ? { range, build: () => candidate } : null;
  });
  if (!candidate) return [];

  const { call, args, closeParen, lambda } = candidate;
  const lambdaFirstToken = lambda.firstToken;
  const lambdaLastToken = lambda.lastToken;
  if (!lambdaFirstToken || !lambdaLastToken) {
    return [];
  }

  const edits: TextEdit[] = [];
  const modifier = lambda.async ? "async " : lambda.sync ? "sync " : "";

  if (args.length > 1) {
    // Replace the `, ` (comma + whitespace) before the lambda with `) ` so the
    // remaining arguments keep their closing parenthesis.
    const prevArg = args[args.length - 2] as { lastToken?: RangedToken };
    const prevArgLastToken = prevArg.lastToken;
    if (!prevArgLastToken) {
      return [];
    }
    edits.push({
      range: {
        start: tokenEndPosition(prevArgLastToken),
        end: tokenStartPosition(lambdaFirstToken)
      },
      newText: `) ${modifier}`
    });
  } else {
    // The lambda is the only argument: drop the opening parenthesis entirely so
    // `foo({ x -> ... })` becomes `foo { x -> ... }`.
    const searchStart = calleeSearchStartOffset(call);
    if (searchStart === null) {
      return [];
    }
    const openParenOffset = text.indexOf("(", searchStart);
    if (openParenOffset < 0) {
      return [];
    }
    edits.push({
      range: {
        start: offsetToPosition(text, openParenOffset),
        end: tokenStartPosition(lambdaFirstToken)
      },
      newText: ` ${modifier}`
    });
  }

  // Remove the now-orphaned closing parenthesis (and any whitespace/comma
  // between the lambda and it).
  edits.push({
    range: {
      start: tokenEndPosition(lambdaLastToken),
      end: tokenEndPosition(closeParen)
    },
    newText: ""
  });

  return [
    {
      title: "Move lambda out of the call parentheses",
      kind: CodeActionKind.QuickFix,
      edit: {
        changes: {
          [uri]: edits
        }
      }
    }
  ];
}
