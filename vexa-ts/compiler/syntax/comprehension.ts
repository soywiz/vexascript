import { type Token, TokenType } from "../lexer/tokenizer";
import {
    ArrayComprehension, ArrayHole, ArrayLiteral, type Expr, ExprStatement, Identifier, MissingExpression,
    SpreadExpression, VarStatement
} from "./ast";
import { forStatement } from "./control";
import { parseAssignment } from "./expression";
import type { Parser } from "./parser";

export function array(p: Parser): ArrayLiteral | ArrayComprehension {
    const startToken = p.getLastReadToken();
    const elements: Expr[] = [];
    let hasMatcherWildcard = false;
    let hasElementSeparator = false;

    while (p.tokens.hasMore) {
        const token = p.peek();
        if (token?.type === TokenType.SYMBOL && token.value === "]") {
            const closeBracket = p.advance();
            const onlyElement = elements[0];
            if (
                !hasElementSeparator &&
                elements.length === 1 &&
                onlyElement instanceof SpreadExpression &&
                onlyElement.comprehensionElement === true &&
                onlyElement.argument instanceof ArrayComprehension
            ) {
                return p.attachNodeBounds(onlyElement.argument, startToken, closeBracket);
            }
            return p.attachNodeBounds(new ArrayLiteral(elements), startToken, closeBracket);
        }

        if (token?.type === TokenType.SYMBOL && token.value === ",") {
            const comma = p.advance();
            hasElementSeparator = true;
            elements.push(p.attachNodeBounds(new ArrayHole(), comma, comma));
            continue;
        }

        const nextToken = p.peek(1);
        const standaloneMatcherWildcard = p.matcherPatternDepth > 0 &&
            token?.type === TokenType.SYMBOL && token.value === "..." &&
            nextToken?.type === TokenType.SYMBOL && (nextToken.value === "," || nextToken.value === "]");
        if (standaloneMatcherWildcard) {
            if (hasMatcherWildcard) {
                p.fail("Array matcher patterns may contain only one '...' wildcard", p.tokenAt(token));
            }
            hasMatcherWildcard = true;
            p.advance();
            const missing = p.attachNodeBounds(new MissingExpression(), token, token);
            elements.push(p.attachNodeBounds(new SpreadExpression(missing, true), token, token));
        } else if (
            p.language === "vexa" &&
            token?.type === TokenType.IDENTIFIER &&
            token.value === "for"
        ) {
            const loop = comprehension(p, token);
            elements.push(p.attachNodeBounds(
                new SpreadExpression(loop, undefined, true),
                loop.firstToken,
                loop.lastToken
            ));
        } else {
            p.arrayLiteralElementDepth += 1;
            try {
                elements.push(parseAssignment(p));
            } finally {
                p.arrayLiteralElementDepth -= 1;
            }
        }

        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
            p.advance();
            hasElementSeparator = true;
            if (p.is("]")) {
                continue;
            }
            continue;
        }

        if (separator?.type === TokenType.SYMBOL && separator.value === "]") {
            continue;
        }

        break;
    }

    p.fail("Expected ',' or ']' in array literal", p.tokenAt());
}

function comprehension(p: Parser, startToken: Token | undefined): ArrayComprehension {
    const loop = forStatement(p, true);
    if (loop.isAwait) {
        p.fail("Array comprehensions do not support 'for await'", loop.firstToken);
    }
    if (!loop.iterationKind || !loop.iterator || !loop.iterable) {
        p.fail("Array comprehensions require a for-in or for-of iterator", loop.firstToken);
    }
    if (!(loop.iterator instanceof VarStatement) && !(loop.iterator instanceof Identifier)) {
        p.fail("Array comprehension iterators must be identifiers or declarations", loop.iterator.firstToken);
    }
    if (!(loop.body instanceof ExprStatement)) {
        p.fail("Array comprehension bodies must be expressions", loop.body.firstToken);
    }

    return p.attachNodeBounds(
        new ArrayComprehension(
            loop.iterator as VarStatement | Identifier,
            loop.iterable,
            (loop.body as ExprStatement).expression,
            loop.iterationKind
        ),
        startToken,
        loop.lastToken
    );
}
