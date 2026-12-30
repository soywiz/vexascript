import { type Token, TokenType } from "../lexer/tokenizer";
import {
    AssignmentExpression, type Expr, FloatLiteral, FunctionExpression, Identifier, IntLiteral,
    ObjectLiteral, type ObjectLiteralProperty, ObjectProperty, ObjectSpreadProperty, StringLiteral,
    type TypeParameter
} from "./ast";
import { parseAssignment } from "./expression";
import type { Parser } from "./parser";
import { returnAnnotation, typeParameters } from "./types";

export function parseObjectLiteral(p: Parser): ObjectLiteral {
    const startToken = p.getLastReadToken();
    if (!(startToken?.type === TokenType.SYMBOL && startToken.value === "{")) {
        p.fail("Expected '{' to start object literal", p.tokenAt(startToken));
    }
    return object(p, startToken);
}

export function object(p: Parser, startToken: Token): ObjectLiteral {
    const properties: ObjectLiteralProperty[] = [];
    let trailingComma = false;

    if (p.take("}")) {
        return p.withNodeBounds(startToken, () => {
            return new ObjectLiteral(properties, trailingComma || undefined);
        });
    }

    while (p.tokens.hasMore) {
        const next = p.peek();
        if (next?.type === TokenType.SYMBOL && next.value === "}") {
            p.advance();
            return p.withNodeBounds(startToken, () => {
                return new ObjectLiteral(properties, trailingComma || undefined);
            });
        }

        if (next?.type === TokenType.SYMBOL && next.value === "...") {
            const spreadToken = p.advance()!;
            const argument = parseAssignment(p);
            properties.push(
                p.attachNodeBounds(
                    new ObjectSpreadProperty(argument),
                    spreadToken,
                    argument.lastToken ?? p.getLastReadToken() ?? spreadToken
                )
            );
        } else {
            const modifier = objectMethodModifier(p);
            if (modifier) p.advance();

            const parsedKey = objectKey(p);
            const key: Expr = parsedKey.key;
            const computed: boolean = parsedKey.computed;
            let separator = p.peek();

            if (!modifier && !computed && key instanceof Identifier && separator?.type === TokenType.SYMBOL &&
                (separator.value === "," || separator.value === "}" || (p.inAssignmentPattern && separator.value === "="))) {
                const target = p.attachNodeBounds(new Identifier(key.name), key.firstToken, key.lastToken);
                let value: Expr = target;
                if (separator.value === "=") {
                    p.advance();
                    const initializer = parseAssignment(p);
                    value = p.attachNodeBounds(new AssignmentExpression("=", target, initializer), key.firstToken, initializer.lastToken);
                }
                properties.push(p.attachNodeBounds(new ObjectProperty(key, value, undefined, true), key.firstToken, value.lastToken));
            } else {
                let methodTypeParameters: TypeParameter[] | undefined;
                if (separator?.type === TokenType.SYMBOL && separator.value === "<") {
                    methodTypeParameters = typeParameters(p);
                    separator = p.peek();
                }

                if (separator?.type === TokenType.SYMBOL && separator.value === "(") {
                const openParen = p.advance();
                const parameters = p.parameters();
                const closeParen = p.advance();
                if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                    p.fail("Expected '(' before object method parameters", p.tokenAt(openParen));
                }
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    p.fail("Expected ')' after object method parameters", p.tokenAt(closeParen));
                }
                let returnType: Identifier | undefined;
                if (p.take(":")) {
                    returnType = returnAnnotation(p);
                }
                const body = p.block();
                const value: FunctionExpression = new FunctionExpression(
                    body,
                    parameters,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    modifier === "async" || undefined,
                    modifier === "sync" || undefined
                );
                if (methodTypeParameters && methodTypeParameters.length > 0) {
                    value.typeParameters = methodTypeParameters;
                }
                if (!computed && key instanceof Identifier) {
                    value.name = p.attachNodeBounds(
                        new Identifier((key as Identifier).name),
                        key.firstToken,
                        key.lastToken
                    );
                }
                if (returnType) {
                    value.returnType = returnType;
                }
                properties.push(
                    p.attachNodeBounds(
                        new ObjectProperty(
                            key,
                            p.attachNodeBounds(value, key.firstToken, body.lastToken ?? p.getLastReadToken() ?? key.lastToken ?? key.firstToken),
                            computed || undefined,
                            undefined,
                            true,
                            modifier === "get" || modifier === "set" ? modifier : undefined
                        ),
                        next,
                        body.lastToken ?? p.getLastReadToken() ?? key.lastToken ?? key.firstToken
                    )
                );
                } else {
                if (modifier) p.fail("Expected '(' after object method name", separator);
                const colon = p.advance();
                if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                    p.fail("Expected ':' after object key", colon);
                }

                const value = parseAssignment(p);
                properties.push(
                    p.attachNodeBounds(
                        new ObjectProperty(key, value, computed || undefined),
                        key.firstToken,
                        p.getLastReadToken() ?? key.lastToken ?? key.firstToken
                    )
                );
                }
            }
        }

        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
            p.advance();
            trailingComma = p.is("}");
            continue;
        }

        if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
            p.advance();
            return p.withNodeBounds(startToken, () => {
                return new ObjectLiteral(properties, trailingComma || undefined);
            });
        }

        break;
    }

    p.fail("Expected ',' or '}' in object literal", p.tokenAt());
}

export function objectKey(p: Parser): { key: Expr; computed: boolean } {
    const token = p.advance();

    if (token?.type === TokenType.SYMBOL && token.value === "[") {
        const key = p.parseExpressionOrThrow();
        const close = p.advance();
        if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
            p.fail("Expected ']' after computed object key", p.tokenAt(close));
        }
        return { key, computed: true };
    }

    if (token?.type === TokenType.IDENTIFIER) {
        return { key: p.buildIdentifierFromToken(token), computed: false };
    }

    if (token?.type === TokenType.STRING) {
        return {
            key: p.attachNodeBounds(new StringLiteral(token.value), token, token),
            computed: false
        };
    }

    if (token?.type === TokenType.NUMBER) {
        const normalizedNumberText = token.value.replace(/_/g, "");
        const explicitInt = normalizedNumberText.endsWith("i");
        if (explicitInt && p.language === "typescript") {
            p.fail("The 'i' integer suffix is only available in VexaScript", p.tokenAt(token));
        }
        const numericText = explicitInt ? normalizedNumberText.slice(0, -1) : normalizedNumberText;
        const numericValue = Number(numericText);
        if (!Number.isFinite(numericValue) || normalizedNumberText.endsWith("n") || normalizedNumberText.endsWith("N") || normalizedNumberText.endsWith("L")) {
            p.fail("Expected identifier, string, number, or computed key in object literal", p.tokenAt(token));
        }
        const key = explicitInt
            ? p.attachNodeBounds(new IntLiteral(numericValue | 0, true), token, token)
            : normalizedNumberText.includes(".") || normalizedNumberText.includes("e") || normalizedNumberText.includes("E")
            ? p.attachNodeBounds(new FloatLiteral(numericValue), token, token)
            : p.attachNodeBounds(new IntLiteral(numericValue), token, token);
        return { key, computed: false };
    }

    p.fail("Expected identifier, string, number, or computed key in object literal", p.tokenAt(token));
}

export function functionExpression(p: Parser, functionKeyword: Token, async: boolean = false, sync: boolean = false): FunctionExpression {
    let generator = false;
    if (p.take("*")) {
        generator = true;
    }

    let name: Identifier | undefined;
    const maybeName = p.peek();
    if (maybeName?.type === TokenType.IDENTIFIER) {
        p.advance();
        name = p.buildIdentifierFromToken(maybeName);
    }

    const generics = typeParameters(p);
    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after function keyword", p.tokenAt(openParen));
    }
    const parameters = p.parameters();
    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after function parameters", p.tokenAt(closeParen));
    }
    let returnType: Identifier | undefined;
    const maybeColon = p.peek();
    if (maybeColon?.type === TokenType.SYMBOL && maybeColon.value === ":") {
        p.advance();
        returnType = returnAnnotation(p);
    }
    const body = p.block();
    const expression: FunctionExpression = new FunctionExpression(body, parameters);
    if (generics.length) expression.typeParameters = generics;
    if (async) {
        expression.async = true;
    }
    if (sync) {
        expression.sync = true;
    }
    if (generator) {
        expression.generator = true;
    }
    if (name) {
        expression.name = name;
    }
    p.attachNonEnumerableToken(expression, "parametersCloseParen", closeParen);
    if (returnType) {
        expression.returnType = returnType;
    }
    return p.attachNodeBounds(
        expression,
        functionKeyword,
        body.lastToken ?? p.getLastReadToken() ?? functionKeyword
    );
}

export function objectMethodModifier(p: Parser): "get" | "set" | "async" | "sync" | undefined {
    const first = p.peek();
    if (first?.type !== TokenType.IDENTIFIER) return undefined;
    const name = first.value;
    if (name !== "get" && name !== "set" && name !== "async" && name !== "sync") return undefined;
    const key = p.peek(1);
    if (key?.type === TokenType.IDENTIFIER || key?.type === TokenType.STRING || key?.type === TokenType.NUMBER ||
        (key?.type === TokenType.SYMBOL && key.value === "[")) return name;
    return undefined;
}
