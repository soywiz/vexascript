import { hasLineBreakBetween } from "../lexer/tokenHelpers";
import { type Token, TokenType } from "../lexer/tokenizer";
import { annotationApplications } from "./annotations";
import {
    ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BigIntLiteral,
    BinaryExpression, type BlockStatement, BooleanLiteral, CallExpression, ChainExpression, CharacterLiteral, CommaExpression,
    ConditionalExpression, type Expr, FloatLiteral, FunctionParameter, Identifier, IntLiteral, LongLiteral,
    MatcherBindingPattern, MemberExpression, MissingExpression, NamedArgument, NewExpression,
    NonNullExpression, NullLiteral, ObjectLiteral, ObjectProperty, PropertyReferenceExpression,
    RangeExpression, RegExpLiteral, SatisfiesExpression, SpreadExpression, StringLiteral, UnaryExpression,
    UndefinedLiteral, UpdateExpression
} from "./ast";
import {
    braceExpression, looksLikeCallLambdaArgument, parseCallLambdaArgument, tailLambdaModifier,
    trailingLambda
} from "./brace";
import { newTarget, parseClassExpression } from "./class";
import { array } from "./comprehension";
import { parseBreakStatement, parseContinueStatement, parseIfStatement, parseThrowStatement, returnExpression } from "./control";
import { jsx } from "./jsx";
import { match, pattern, startsMatchArm } from "./match";
import { functionExpression, object } from "./object";
import { type Parser, rethrowUnlessParseError } from "./parser";
import { consumeGenericCloseAngle, returnAnnotation, typeAnnotation, typeParameters } from "./types";

const BINARY_OPERATOR_INFO: Record<InfixOperator, { precedence: number; assoc: BinaryAssoc }> = {
    // Below the binary loop. Each pipeline stage establishes its own lexical topic.
    "|>": { precedence: 0, assoc: "left" },
    "||": { precedence: 1, assoc: "left" },
    "??": { precedence: 1, assoc: "left" },
    "&&": { precedence: 2, assoc: "left" },
    "|": { precedence: 3, assoc: "left" },
    "^": { precedence: 4, assoc: "left" },
    "&": { precedence: 5, assoc: "left" },
    "==": { precedence: 6, assoc: "left" },
    "!=": { precedence: 6, assoc: "left" },
    "===": { precedence: 6, assoc: "left" },
    "!==": { precedence: 6, assoc: "left" },
    "<": { precedence: 7, assoc: "left" },
    ">": { precedence: 7, assoc: "left" },
    "<=": { precedence: 7, assoc: "left" },
    ">=": { precedence: 7, assoc: "left" },
    "<=>": { precedence: 7, assoc: "left" },
    "in": { precedence: 7, assoc: "left" },
    "instanceof": { precedence: 7, assoc: "left" },
    "is": { precedence: 7, assoc: "left" },
    "<<": { precedence: 8, assoc: "left" },
    ">>": { precedence: 8, assoc: "left" },
    ">>>": { precedence: 8, assoc: "left" },
    "...": { precedence: 9, assoc: "left" },
    "..<": { precedence: 9, assoc: "left" },
    "+": { precedence: 10, assoc: "left" },
    "-": { precedence: 10, assoc: "left" },
    "*": { precedence: 11, assoc: "left" },
    "/": { precedence: 11, assoc: "left" },
    "\\": { precedence: 11, assoc: "left" },
    "%": { precedence: 11, assoc: "left" },
    "**": { precedence: 12, assoc: "right" }
};

const ASSIGNMENT_OPERATORS: readonly AssignmentOperator[] = ["=", "+=", "-=", "%=", "*=", "**=", "/=", "&=", "|=", "^=", "&&=", "||=", "??=", "<<=", ">>=", ">>>="];

type InfixOperator = BinaryOperator | "..." | "..<";

type BinaryAssoc = "left" | "right";

type AssignmentOperator = AssignmentExpression["operator"];

type BinaryOperator = BinaryExpression["operator"];

function canRecoverMissingMemberIdentifier(operator: Token, nextToken?: Token): boolean {
    if (!nextToken || nextToken.type === TokenType.END_OF_FILE) {
        return false;
    }
    if (hasLineBreakBetween(operator, nextToken)) {
        return true;
    }
    return nextToken.type === TokenType.SYMBOL && (nextToken.value === "}" || nextToken.value === ";");
}

function startsMatchBody(p: Parser): boolean {
    const first = p.peek();
    if (first?.type !== TokenType.SYMBOL) return false;
    if (first.value !== "(") return first.value === "{";
    let depth = 1;
    for (let index = 1; ; index++) {
        const token = p.peek(index);
        if (!token || token.type === TokenType.END_OF_FILE) return false;
        if (token.type !== TokenType.SYMBOL) continue;
        if (token.value === "(") depth++;
        if (token.value === ")" && --depth === 0) return p.peek(index + 1)?.value === "{";
    }
}

export function buildBinary(p: Parser, operator: BinaryOperator, operatorToken: Token, left: Expr, right: Expr): BinaryExpression {
    const binary = p.attachNodeBounds(new BinaryExpression(operator, left, right), left.firstToken, right.lastToken ?? p.getLastReadToken());
    if (operatorToken.type === TokenType.IDENTIFIER && (operatorToken.value === "and" || operatorToken.value === "or")) {
        binary.matcherCombinator = true;
    }
    return p.attachNonEnumerableToken(binary, "operatorToken", operatorToken);
}

function binaryOperatorFromToken(p: Parser, token: Token | undefined): InfixOperator | undefined {
    if (!token) {
        return undefined;
    }

    if (p.matcherPatternDepth > 0) {
        if (token.type === TokenType.IDENTIFIER && token.value === "and") return "&&";
        if (token.type === TokenType.IDENTIFIER && token.value === "or") return "||";
        return undefined;
    }

    if (token.type === TokenType.SYMBOL) {
        const candidate = token.value as InfixOperator;
        return candidate in BINARY_OPERATOR_INFO ? candidate : undefined;
    }

    if (token.type === TokenType.IDENTIFIER && (token.value === "in" || token.value === "is" || token.value === "instanceof")) {
        return token.value as BinaryOperator;
    }

    return undefined;
}

export function parseBinaryExpression(p: Parser, minPrecedence: number = 1): Expr {
    let left = parseUnary(p);

    while (p.tokens.hasMore) {
        const token = p.peek();
        if (
            p.subjectMatchArmBodyDepth > 0 &&
            token?.type === TokenType.SYMBOL &&
            (token.value === "<" || token.value === "<=" || token.value === ">" || token.value === ">=") &&
            left.lastToken &&
            hasLineBreakBetween(left.lastToken, token) &&
            startsMatchArm(p, true)
        ) {
            break;
        }
        const operator = binaryOperatorFromToken(p, token);
        if (!operator) {
            break;
        }

        const info = BINARY_OPERATOR_INFO[operator];
        if (!info || info.precedence < minPrecedence) {
            break;
        }

        p.advance();
        const nextMinPrecedence = info.assoc === "left" ? info.precedence + 1 : info.precedence;
        const right = operator === "is"
            ? pattern(p)
            : parseBinaryExpression(p, nextMinPrecedence);

        if (operator === "..." || operator === "..<") {
            left = p.attachNodeBounds(new RangeExpression(left, right, operator === "..<"), left.firstToken, right.lastToken ?? p.getLastReadToken());
            continue;
        }

        left = buildBinary(p, operator, token as Token, left, right);
    }

    return left;
}

function parseArrowFunctionBody(p: Parser): Expr | BlockStatement {
    const maybeBlock = p.peek();
    if (maybeBlock?.type === TokenType.SYMBOL && maybeBlock.value === "{") {
        return p.block();
    }
    return parseAssignment(p);
}

function tryParseArrowFunctionExpression(p: Parser): ArrowFunctionExpression | null {
    const startOffset = p.tokens.offset;
    let async = false;
    let sync = false;
    let first = p.peek();
    let arrowParameterToken: Token | undefined;
    if (first?.type === TokenType.IDENTIFIER && first.value === "async" && p.peek(1)?.type === TokenType.SYMBOL && (p.peek(1)?.value === "(" || p.peek(1)?.value === "<")) {
        async = true;
        p.advance();
        first = p.peek();
    } else if (first?.type === TokenType.IDENTIFIER && first.value === "sync" && p.peek(1)?.type === TokenType.SYMBOL && (p.peek(1)?.value === "(" || p.peek(1)?.value === "<")) {
        sync = true;
        p.advance();
        first = p.peek();
    } else if (first?.type === TokenType.IDENTIFIER && first.value === "async" && p.peek(1)?.type === TokenType.IDENTIFIER && p.is("=>", 2)) {
        async = true;
        p.advance();
        first = p.peek();
        arrowParameterToken = first;
    } else if (first?.type === TokenType.IDENTIFIER && first.value === "sync" && p.peek(1)?.type === TokenType.IDENTIFIER && p.is("=>", 2)) {
        sync = true;
        p.advance();
        first = p.peek();
        arrowParameterToken = first;
    }
    if (!first) {
        return null;
    }

    if (
        first.type === TokenType.IDENTIFIER &&
        p.is("=>", 1)
    ) {
        p.advance();
        const parameter = p.attachNodeBounds(
            new FunctionParameter(p.buildIdentifierFromToken(first)),
            first,
            first
        );
        p.advance();
        const body = parseArrowFunctionBody(p);
        return p.attachNodeBounds(
            new ArrowFunctionExpression(
                body,
                [parameter],
                undefined,
                async || undefined,
                sync || undefined
            ),
            arrowParameterToken ?? first,
            body.lastToken ?? p.getLastReadToken() ?? arrowParameterToken ?? first
        );
    }

    if (first.type !== TokenType.SYMBOL || (first.value !== "(" && first.value !== "<")) {
        return null;
    }

    let matched = false;
    try {
        const generics = first.value === "<" ? typeParameters(p) : undefined;
        const openParen = p.advance();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            return null;
        }
        const parameters = p.parameters();
        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            return null;
        }
        let returnType: Identifier | undefined;
        if (p.take(":")) {
            returnType = returnAnnotation(p);
        }
        const arrow = p.peek();
        if (!(arrow?.type === TokenType.SYMBOL && arrow.value === "=>")) {
            return null;
        }
        p.advance();
        const body = parseArrowFunctionBody(p);
        const expression = new ArrowFunctionExpression(
            body, parameters, undefined, async || undefined, sync || undefined, returnType
        );
        if (generics?.length) expression.typeParameters = generics;
        matched = true;
        return p.attachNodeBounds(expression, first, body.lastToken ?? p.getLastReadToken() ?? first);
    } catch (error) {
        rethrowUnlessParseError(error);
        return null;
    } finally {
        if (!matched) p.rewind(startOffset);
    }
}

export function afterGroup(p: Parser, start: number, close: string): number {
    const open = p.tokens.items[start]!.value;
    let depth = 1;
    for (let i = start + 1; i < p.tokens.items.length; i++) {
        const token = p.tokens.items[i]!;
        if (token.type !== TokenType.SYMBOL) continue;
        if (token.value === open) depth++;
        if (token.value === close && --depth === 0) return i + 1;
    }
    return -1;
}

// A brace inside a destructuring target is an object pattern even when
// { x } or { x = value } could otherwise be a VexaScript brace lambda.
function startsAssignmentPattern(p: Parser, start: number): boolean {
    const end = afterGroup(p, start, p.tokens.items[start]!.value === "{" ? "}" : "]");
    const token = p.tokens.items[end];
    return token?.type === TokenType.SYMBOL && token.value === "=";
}

export function assignmentPattern(p: Parser, open: Token): Expr {
    p.inAssignmentPattern = true;
    try {
        return open.value === "{" ? object(p, open) : array(p);
    } finally {
        p.inAssignmentPattern = false;
    }
}

function expressionFromQuotedToken(p: Parser, token: Token): Expr {
    const node = token.type === TokenType.CHARACTER && [...token.value].length === 1
        ? new CharacterLiteral(token.value.codePointAt(0) ?? 0)
        : new StringLiteral(token.value);
    return p.attachNodeBounds(node, token, token);
}

export function primary(p: Parser): Expr {
    if (p.language === "vexa" && p.peek()?.type === TokenType.TOPIC) {
        const topic = p.advance()!;
        if (!p.pipeTopic) p.fail("Pipeline topic '%' requires an enclosing pipeline", topic);
        p.pipeTopic.used = true;
        return p.buildIdentifierFromToken(topic);
    }
    if (p.is("@")) {
        const annotations = annotationApplications(p);
        const keyword = p.advance();
        if (keyword?.value !== "class") p.fail("Expected 'class' after decorator", p.tokenAt(keyword));
        const expression = parseClassExpression(p, keyword);
        expression.annotations = annotations;
        return p.attachNodeBounds(expression, annotations[0]?.firstToken, expression.lastToken);
    }
    const token = p.advance();

    if (token?.type === TokenType.SYMBOL && token.value === "...") {
        const argument = parseUnary(p);
        return p.attachNodeBounds(new SpreadExpression(argument), token, argument.lastToken ?? p.getLastReadToken() ?? token);
    }

    if (token?.type === TokenType.SYMBOL && token.value === "(") {
        if (p.is(")")) {
            const close = p.advance();
            return p.attachNodeBounds(new MissingExpression(), token, close ?? token);
        }
        const expr = p.parseExpressionOrThrow();
        const close = p.advance();
        if (close?.type !== TokenType.SYMBOL || close.value !== ")") {
            p.fail("Expected ')' after parenthesized expression", p.tokenAt(close));
        }
        return p.attachNonEnumerableToken(expr, "groupCloseToken", close);
    }

    if (token?.type === TokenType.SYMBOL && (token.value === "[" || token.value === "{") &&
        !p.inAssignmentPattern && startsAssignmentPattern(p, p.tokens.offset - 1)) {
        return assignmentPattern(p, token);
    }
    if (token?.type === TokenType.SYMBOL && token.value === "[") {
        return array(p);
    }

    if (token?.type === TokenType.SYMBOL && token.value === "{") {
        if (p.matcherPatternDepth > 0 || p.inAssignmentPattern) {
            return object(p, token);
        }
        return braceExpression(p, token);
    }

    if (token?.type === TokenType.NUMBER) {
        const normalizedNumberText = token.value.replace(/_/g, "");
        const explicitInt = normalizedNumberText.endsWith("i");
        if (explicitInt && p.language === "typescript") {
            p.fail("The 'i' integer suffix is only available in VexaScript", p.tokenAt(token));
        }
        if (normalizedNumberText.endsWith("n") || normalizedNumberText.endsWith("N")) {
            const raw = normalizedNumberText.slice(0, -1);
            try {
                return p.attachNodeBounds(
                    new BigIntLiteral(BigInt(raw)),
                    token,
                    token
                );
            } catch {
                p.fail("Invalid bigint literal", p.tokenAt(token));
            }
        }
        if (normalizedNumberText.endsWith("L")) {
            const raw = normalizedNumberText.slice(0, -1);
            try {
                return p.attachNodeBounds(
                    new LongLiteral(BigInt(raw)),
                    token,
                    token
                );
            } catch {
                p.fail("Invalid long literal", p.tokenAt(token));
            }
        }
        const numericText = explicitInt ? normalizedNumberText.slice(0, -1) : normalizedNumberText;
        const numericValue = Number(numericText);
        if (!Number.isFinite(numericValue)) {
            p.fail("Invalid numeric literal", p.tokenAt(token));
        }
        if (explicitInt) {
            return p.attachNodeBounds(
                new IntLiteral(numericValue | 0, true),
                token,
                token
            );
        }
        if (normalizedNumberText.includes(".") || normalizedNumberText.includes("e") || normalizedNumberText.includes("E")) {
            return p.attachNodeBounds(
                new FloatLiteral(numericValue),
                token,
                token
            );
        }
        return p.attachNodeBounds(
            new IntLiteral(numericValue),
            token,
            token
        );
    }

    if (token?.type === TokenType.STRING || token?.type === TokenType.CHARACTER) {
        return expressionFromQuotedToken(p, token);
    }

    if (token?.type === TokenType.REGEXP) {
        const lastSlashIndex = token.value.lastIndexOf("/");
        const patternText = token.value.slice(1, lastSlashIndex);
        const flags = token.value.slice(lastSlashIndex + 1);
        return p.attachNodeBounds(
            new RegExpLiteral(patternText, flags),
            token,
            token
        );
    }

    if (token?.type === TokenType.IDENTIFIER) {
        if (token.value === "val" && p.matcherBindingDepth > 0) {
            const nameToken = p.advance();
            if (nameToken?.type !== TokenType.IDENTIFIER) {
                p.fail("Expected a binding name after 'val' in matcher pattern", p.tokenAt(nameToken));
            }
            const name = p.buildIdentifierFromToken(nameToken);
            let annotation: Identifier | undefined;
            if (p.take(":")) {
                annotation = typeAnnotation(p);
            }
            return p.attachNodeBounds(
                new MatcherBindingPattern(name, annotation),
                token,
                annotation?.lastToken ?? name.lastToken ?? nameToken
            );
        }
        if (token.value === "match" && p.language !== "typescript" && startsMatchBody(p)) {
            return match(p, token);
        }
        if (token.value === "function") {
            return functionExpression(p, token);
        }
        if (
            token.value === "async" &&
            p.is("function")
        ) {
            p.advance();
            return functionExpression(p, token, true);
        }
        if (
            token.value === "sync" &&
            p.is("function")
        ) {
            p.advance();
            return functionExpression(p, token, false, true);
        }
        if (token.value === "true" || token.value === "false") {
            return p.attachNodeBounds(
                new BooleanLiteral(token.value === "true"),
                token,
                token
            );
        }
        if (token.value === "null") {
            return p.attachNodeBounds(new NullLiteral(), token, token);
        }
        if (token.value === "undefined") {
            return p.attachNodeBounds(new UndefinedLiteral(), token, token);
        }
        if (token.value === "class") {
            return parseClassExpression(p, token);
        }
        if (
            token.value === "this" &&
            p.is("@") &&
            p.peek(1)?.type === TokenType.IDENTIFIER
        ) {
            p.advance();
            const label = p.advance()!;
            return p.attachNodeBounds(
                new Identifier("this", label.value),
                token,
                label
            );
        }
        return p.buildIdentifierFromToken(token);
    }

    p.fail("Expected a number literal, string literal, identifier, '(', '[' or '{'", p.tokenAt(token));
}

export function parsePostfix(p: Parser): Expr {
    return postfix(p, primary(p));
}

export function parsePropertyReferencePostfix(p: Parser, receiver: Expr, operator: Token): Expr {
    p.advance();
    const property = p.advance();
    if (property?.type !== TokenType.IDENTIFIER) {
        p.fail(
            "Expected identifier after '::'",
            p.tokenAt(property?.type === TokenType.END_OF_FILE ? operator : property ?? operator)
        );
    }
    return p.attachNodeBounds(new PropertyReferenceExpression(receiver, p.buildIdentifierFromToken(property)), receiver.firstToken, property);
}

function postfix(p: Parser, initialExpr: Expr): Expr {
    let expr = initialExpr;
    let pendingTypeArguments: Identifier[] | undefined;

    while (p.tokens.hasMore) {
        const token = p.peek();

        if (token?.template) {
            const { argumentOffsets, endOffset, parts } = token.template;
            const argumentsList: Expr[] = [];
            for (const offset of argumentOffsets) {
                let current = p.peek();
                while (current && (current.range.start.offset < offset ||
                    (current.range.start.offset === offset && (current.type !== TokenType.SYMBOL || current.value !== "(")))) {
                    p.advance();
                    current = p.peek();
                }
                if (current?.range.start.offset !== offset) {
                    p.fail("Expected template interpolation", p.tokenAt(current));
                }
                argumentsList.push(primary(p));
            }
            while ((p.peek()?.range.start.offset ?? endOffset) < endOffset) {
                p.advance();
            }
            expr = p.attachNodeBounds(
                new CallExpression(expr, argumentsList, pendingTypeArguments, undefined, parts),
                expr.firstToken,
                p.getLastReadToken() ?? token
            );
            pendingTypeArguments = undefined;
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "<") {
            const parsedTypeArguments = typeArgumentsFollowedBy(p, "(");
            if (parsedTypeArguments) {
                pendingTypeArguments = parsedTypeArguments;
                continue;
            }
        }

        if (token?.type === TokenType.SYMBOL && token.value === "?." && p.peek(1)?.type === TokenType.SYMBOL &&
            (p.peek(1)?.value === "(" || p.peek(1)?.value === "<")) {
            p.advance();
            if (p.peek()?.value === "<") {
                const genericArgs = typeArgumentsFollowedBy(p, "(");
                if (!genericArgs) p.fail("Expected type arguments for optional call", p.peek());
                pendingTypeArguments = genericArgs;
            }
            const parsedArguments = callArguments(p);
            const args = parsedArguments.args;
            const close = parsedArguments.close;
            expr = p.attachNodeBounds(
                new CallExpression(expr, args, pendingTypeArguments, true),
                expr.firstToken,
                close
            );
            pendingTypeArguments = undefined;
            continue;
        }

        if (
            token?.type === TokenType.SYMBOL && token.value === "?." &&
            p.is("{", 1)
        ) {
            p.advance();
            const tailLambda = trailingLambda(p);
            const receiverBlock = new CallExpression(expr, [tailLambda], pendingTypeArguments, true);
            receiverBlock.receiverBlockShorthand = true;
            expr = p.attachNodeBounds(
                receiverBlock,
                expr.firstToken,
                tailLambda.lastToken ?? p.getLastReadToken()
            );
            pendingTypeArguments = undefined;
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "?." && p.is("[", 1)) {
            p.advance();
            p.advance();
            const property = p.parseExpressionOrThrow();
            const close = p.advance();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                p.fail("Expected ']' after optional computed member access", p.tokenAt(close));
            }

            expr = new MemberExpression(expr, property, true, true);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "::") {
            if (hasLineBreakBetween(expr.lastToken, token)) {
                break;
            }
            expr = parsePropertyReferencePostfix(p, expr, token);
            continue;
        }

        if (
            token?.type === TokenType.SYMBOL && token.value === "." &&
            p.is("{", 1)
        ) {
            p.advance();
            const tailLambda = trailingLambda(p);
            const receiverBlock = new CallExpression(expr, [tailLambda]);
            receiverBlock.receiverBlockShorthand = true;
            expr = p.attachNodeBounds(
                receiverBlock,
                expr.firstToken,
                tailLambda.lastToken ?? p.getLastReadToken()
            );
            continue;
        }

        if (
            token?.type === TokenType.SYMBOL && token.value === "!." &&
            p.is("{", 1)
        ) {
            p.advance();
            const tailLambda = trailingLambda(p);
            const nonNullReceiver = p.attachNodeBounds(
                new NonNullExpression(expr),
                expr.firstToken,
                token
            );
            const receiverBlock = new CallExpression(nonNullReceiver, [tailLambda]);
            receiverBlock.receiverBlockShorthand = true;
            expr = p.attachNodeBounds(
                receiverBlock,
                expr.firstToken,
                tailLambda.lastToken ?? p.getLastReadToken()
            );
            continue;
        }

        if (token?.type === TokenType.SYMBOL && (token.value === "." || token.value === "?." || token.value === "!.")) {
            p.advance();
            const property: Token | undefined = p.tryParsePrivateIdentifierToken() ?? p.advance() ?? undefined;
            if (property?.type !== TokenType.IDENTIFIER) {
                if (canRecoverMissingMemberIdentifier(token, property)) {
                    const errorToken = p.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token);
                    p.errors.push({
                        message: `Expected identifier after '${token.value}'`,
                        ...(errorToken ? { token: errorToken } : {})
                    });
                    if (property && property.type !== TokenType.END_OF_FILE) {
                        p.rewind(p.tokens.offset - 1);
                    }
                    break;
                }
                p.fail(
                    `Expected identifier after '${token.value}'`,
                    p.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token)
                );
            }

            expr = new MemberExpression(expr, p.buildIdentifierFromToken(property), false, token.value === "?." ? true : undefined, token.value === "!." ? true : undefined);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, property);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "!" && !hasLineBreakBetween(expr.lastToken, token)) {
            p.advance();
            expr = p.attachNodeBounds(new NonNullExpression(expr), expr.firstToken, token);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "[") {
            if (hasLineBreakBetween(expr.lastToken, token)) {
                break;
            }
            p.advance();
            const property = p.parseExpressionOrThrow();
            const close = p.advance();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                p.fail("Expected ']' after computed member access", p.tokenAt(close));
            }

            expr = new MemberExpression(expr, property, true);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "(") {
            const parsedArguments = callArguments(p);
            const args = parsedArguments.args;
            const close = parsedArguments.close;
            expr = p.attachNodeBounds(
                new CallExpression(expr, args, pendingTypeArguments),
                expr.firstToken,
                close
            );
            pendingTypeArguments = undefined;
            continue;
        }

        if ((token?.type === TokenType.STRING || token?.type === TokenType.CHARACTER) &&
            !hasLineBreakBetween(expr.lastToken, token)) {
            p.advance();
            expr = p.attachNodeBounds(new CallExpression(
                expr,
                [
                    expressionFromQuotedToken(p, token)
                ],
                pendingTypeArguments
            ), expr.firstToken, token);
            pendingTypeArguments = undefined;
            continue;
        }

        const modifier = token && !hasLineBreakBetween(expr.lastToken, token)
            ? tailLambdaModifier(p)
            : undefined;
        if (
            (token?.type === TokenType.SYMBOL && token.value === "{" && !hasLineBreakBetween(expr.lastToken, token)) ||
            modifier
        ) {
            const tailLambda = trailingLambda(p, modifier);
            if (expr instanceof NewExpression) {
                const newExpression = expr as NewExpression;
                expr = p.attachNodeBounds(
                    new NewExpression(
                        newExpression.callee,
                        [...(newExpression.args ?? []), tailLambda],
                        newExpression.typeArguments
                    ),
                    newExpression.firstToken,
                    tailLambda.lastToken ?? p.getLastReadToken()
                );
                continue;
            }
            if (expr instanceof CallExpression) {
                const call = expr as CallExpression;
                const newCall = p.attachNodeBounds(
                    new CallExpression(
                        call.callee,
                        [...call.args, tailLambda],
                        call.typeArguments
                    ),
                    call.firstToken,
                    tailLambda.lastToken ?? p.getLastReadToken()
                );
                expr = newCall;
                continue;
            }
            expr = p.attachNodeBounds(
                new CallExpression(expr, [tailLambda]),
                expr.firstToken,
                tailLambda.lastToken ?? p.getLastReadToken()
            );
            continue;
        }

        if (token?.type === TokenType.SYMBOL && (token.value === "++" || token.value === "--")) {
            if (hasLineBreakBetween(expr.lastToken, token)) {
                break;
            }
            p.advance();
            checkTopicWrite(p, expr, token);
            return p.attachNodeBounds(new UpdateExpression(token.value, expr, false), expr.firstToken, token);
        }

        break;
    }

    return expr;
}

/**
 * Parses a named call argument of the form `name: value`. Returns `null`
 * when the upcoming tokens are not a named argument (an identifier directly
 * followed by `:`), so the caller can fall back to a positional argument.
 * A leading `identifier :` is unambiguous in argument position: positional
 * expressions never start that way (ternaries begin with `cond ?`).
 */
export function tryParseNamedArgument(p: Parser): Expr | null {
    const nameToken = p.peek();
    const colonToken = p.peek(1);
    if (
        nameToken?.type !== TokenType.IDENTIFIER ||
        colonToken?.type !== TokenType.SYMBOL ||
        colonToken.value !== ":"
    ) {
        return null;
    }
    p.advance();
    p.advance();
    const value = parseAssignment(p);
    return p.attachNodeBounds(
        new NamedArgument(p.buildIdentifierFromToken(nameToken), value),
        nameToken,
        value.lastToken ?? p.getLastReadToken() ?? nameToken
    );
}

export function callArguments(p: Parser): { args: Expr[]; close: Token } {
    const open = p.advance();
    if (open?.type !== TokenType.SYMBOL || open.value !== "(") {
        p.fail("Expected '(' before call arguments", p.tokenAt(open));
    }
    const args: Expr[] = [];

    while (p.tokens.hasMore) {
        const next = p.peek();
        if (next?.type === TokenType.SYMBOL && next.value === ")") {
            break;
        }
        if (next?.type === TokenType.SYMBOL && next.value === ",") {
            const comma = p.advance();
            const errorToken = p.tokenAt(comma);
            p.errors.push({
                message: "Expected a number literal, string literal, identifier, '(', '[' or '{'",
                ...(errorToken ? { token: errorToken } : {})
            });
            args.push(p.attachNodeBounds(new MissingExpression(), comma, comma));
            continue;
        }

        if (!(p.is(")"))) {
            const namedArgument = tryParseNamedArgument(p);
            if (namedArgument) {
                args.push(namedArgument);
            } else {
                const modifier = tailLambdaModifier(p);
                args.push(
                    modifier || looksLikeCallLambdaArgument(p)
                        ? parseCallLambdaArgument(p, modifier)
                        : parseAssignment(p)
                );
            }
            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                p.advance();
                if (p.is(")")) {
                    break;
                }
                continue;
            }
            break;
        }
    }

    const close = p.advance();
    if (close?.type !== TokenType.SYMBOL || close.value !== ")") {
        p.fail("Expected ')' after call arguments", p.tokenAt(close));
    }
    return { args, close };
}

function parseUnary(p: Parser): Expr {
    const matcherOperator = p.peek();
    if (
        p.matcherPatternDepth > 0 &&
        matcherOperator?.type === TokenType.SYMBOL &&
        (matcherOperator.value === "<" || matcherOperator.value === "<=" || matcherOperator.value === ">" || matcherOperator.value === ">=")
    ) {
        p.advance();
        const right = parseUnary(p);
        const missing = p.attachNodeBounds(new MissingExpression(), matcherOperator, matcherOperator);
        const comparison = buildBinary(p, matcherOperator.value as BinaryOperator, matcherOperator, missing, right);
        comparison.matcherRelational = true;
        return comparison;
    }

    if (p.jsx) {
        const token = p.peek();
        if (token?.type === TokenType.SYMBOL && token.value === "<") {
            return jsx(p);
        }
    } else {
        const angleBracketAssertion = tryParseAngleBracketTypeAssertion(p);
        if (angleBracketAssertion) {
            return angleBracketAssertion;
        }
    }

    const token = p.peek();
    if (p.language === "vexa" && token?.type === TokenType.IDENTIFIER) {
        switch (token.value) {
            case "if":
                return parseIfStatement(p);
            case "return":
                return returnExpression(p);
            case "throw":
                return parseThrowStatement(p);
            case "continue":
                return parseContinueStatement(p);
            case "break":
                return parseBreakStatement(p);
        }
    }
    if (token?.type === TokenType.IDENTIFIER && token.value === "new") {
        const newKeyword = p.advance();
        const constructorTarget = newTarget(p, newKeyword);

        const statement: NewExpression = new NewExpression(constructorTarget.callee);

        if (constructorTarget.arguments) {
            statement.args = constructorTarget.arguments;
        }
        if (constructorTarget.typeArguments) {
            statement.typeArguments = constructorTarget.typeArguments;
        }

        const newExpression = p.attachNodeBounds(
            statement,
            newKeyword,
            constructorTarget.lastToken ?? p.getLastReadToken() ?? newKeyword
        );
        return postfix(p, newExpression);
    }
    if (token?.type === TokenType.SYMBOL && (token.value === "++" || token.value === "--")) {
        p.advance();
        const argument = parseUnary(p);
        checkTopicWrite(p, argument, token);
        return p.attachNodeBounds(new UpdateExpression(token.value, argument, true), token, argument.lastToken ?? p.getLastReadToken());
    }
    if (token?.type === TokenType.SYMBOL && (token.value === "+" || token.value === "-")) {
        p.advance();
        const argument = parseUnary(p);
        return p.attachNodeBounds(new UnaryExpression(token.value, argument), token, argument.lastToken ?? p.getLastReadToken());
    }
    if (token?.type === TokenType.SYMBOL && (token.value === "!" || token.value === "~")) {
        p.advance();
        const argument = parseUnary(p);
        return p.attachNodeBounds(new UnaryExpression(token.value, argument), token, argument.lastToken ?? p.getLastReadToken());
    }
    if (
        token?.type === TokenType.IDENTIFIER &&
        (token.value === "typeof" || token.value === "void" || token.value === "delete" || token.value === "await" || token.value === "yield")
    ) {
        p.advance();
        let operator: UnaryExpression["operator"] = token.value;
        if (token.value === "yield" && p.is("*")) {
            p.advance();
            operator = "yield*";
        }
        const argument = p.language === "vexa" && (operator === "yield" || operator === "yield*")
            ? parseAssignment(p) : parseUnary(p);
        return p.attachNodeBounds(new UnaryExpression(operator, argument), token, argument.lastToken ?? p.getLastReadToken());
    }
    if (token?.type === TokenType.IDENTIFIER && token.value === "go") {
        const next = p.peek(1);
        // `go` is a contextual keyword: it only acts as the no-await operator when an operand
        // follows on the same line (a restricted production, like `yield`). Otherwise it is a
        // plain identifier, so existing code using `go` as a variable keeps working.
        const startsExpression =
            next?.type === TokenType.IDENTIFIER &&
            next.value !== "in" &&
            next.value !== "instanceof" &&
            next.value !== "is" &&
            next.value !== "as" &&
            next.range.start.line === token.range.end.line;
        if (startsExpression) {
            p.advance();
            const argument = parseUnary(p);
            return p.attachNodeBounds(new UnaryExpression("go", argument), token, argument.lastToken ?? p.getLastReadToken());
        }
    }

    return parsePostfix(p);
}

function tryParseAngleBracketTypeAssertion(p: Parser): AsExpression | null {
    const checkpoint = p.tokens.offset;
    const open = p.peek();
    if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
        return null;
    }

    p.advance();
    try {
        const annotation = typeAnnotation(p);
        if (!consumeGenericCloseAngle(p)) {
            p.rewind(checkpoint);
            return null;
        }
        const expression = parseUnary(p);
        return p.attachNodeBounds(new AsExpression(expression, annotation), open, expression.lastToken ?? p.getLastReadToken() ?? open);
    } catch (error) {
        p.rewind(checkpoint);
        rethrowUnlessParseError(error);
        return null;
    }
}

// A following dot selects an extension receiver. An opening parenthesis or
// template selects a generic call. A failed probe leaves shifts untouched.
export function typeArgumentsFollowedBy(p: Parser, next: "." | "("): Identifier[] | null {
    const start = p.tokens.offset;
    if (!p.take("<")) return null;
    const args: Identifier[] = [];
    try {
        do {
            args.push(typeAnnotation(p));
        } while (p.take(","));
        if (consumeGenericCloseAngle(p) && (p.is(next) || next === "(" && p.peek()?.template)) {
            return args;
        }
    } catch (error) {
        rethrowUnlessParseError(error);
    }
    p.rewind(start);
    return null;
}

function parseAsExpression(p: Parser): Expr {
    let expression = parseBinaryExpression(p);
    while (
        p.peek()?.type === TokenType.IDENTIFIER
        && (p.peek()?.value === "as" || p.peek()?.value === "satisfies")
    ) {
        const operator = p.peek()?.value;
        p.advance();
        const annotation = typeAnnotation(p);
        expression = operator === "satisfies"
            ? p.attachNodeBounds(new SatisfiesExpression(expression, annotation), expression.firstToken, annotation.lastToken ?? p.getLastReadToken())
            : p.attachNodeBounds(new AsExpression(expression, annotation), expression.firstToken, annotation.lastToken ?? p.getLastReadToken());
    }
    return expression;
}

function checkTopicWrite(p: Parser, target: Expr, operator: Token): void {
    if (target instanceof Identifier && target.name === "%") {
        p.fail("Cannot assign to pipeline topic '%'", operator);
    } else if (target instanceof ArrayLiteral) {
        for (const element of target.elements) checkTopicWrite(p, element, operator);
    } else if (target instanceof ObjectLiteral) {
        for (const property of target.properties) {
            checkTopicWrite(p, property instanceof ObjectProperty ? property.value : property.argument, operator);
        }
    } else if (target instanceof SpreadExpression) {
        checkTopicWrite(p, target.argument, operator);
    }
}

function parsePipelineBody(p: Parser, pipe: Token): Expr {
    const outer = p.pipeTopic;
    const topic = { used: false };
    p.pipeTopic = topic;
    try {
        const start = p.peek();
        if (start?.type === TokenType.IDENTIFIER && start.value === "yield") {
            p.fail("Parenthesize the pipeline body", start);
        }
        const body = parseAsExpression(p);
        const next = p.peek();
        if (next?.type === TokenType.SYMBOL && (next.value === "?" || next.value === "=>" ||
            ASSIGNMENT_OPERATORS.includes(next.value as AssignmentOperator))) {
            p.fail("Parenthesize the pipeline body", next);
        }
        if (!topic.used) p.fail("Pipeline body must use topic '%'", pipe);
        return body;
    } finally {
        p.pipeTopic = outer;
    }
}

function parseConditional(p: Parser, allowChain: boolean): Expr {
    let test = parseAsExpression(p);
    while (p.language === "vexa") {
        const next = p.peek();
        if (next?.type !== TokenType.SYMBOL) break;
        if (allowChain && next.value === "..") {
            test = chain(p, test);
            if (p.peek()?.value !== "|>") return test;
        } else if (next.value !== "|>") {
            break;
        }
        const pipe = p.advance()!;
        test = buildBinary(p, "|>", pipe, test, parsePipelineBody(p, pipe));
    }
    const maybeQuestion = p.peek();
    if (!(maybeQuestion?.type === TokenType.SYMBOL && maybeQuestion.value === "?")) {
        return test;
    }

    p.advance();
    const consequent = parseAssignment(p);
    const colon = p.advance();
    if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
        p.fail("Expected ':' in conditional expression", p.tokenAt(colon));
    }
    const alternate = parseAssignment(p);

    return p.attachNodeBounds(new ConditionalExpression(test, consequent, alternate), test.firstToken, alternate.lastToken ?? p.getLastReadToken());
}

export function sequenceExpression(p: Parser): Expr {
    const first = parseAssignment(p);
    const expressions: Expr[] = [first];

    while (p.take(",")) {
        expressions.push(parseAssignment(p));
    }

    if (expressions.length === 1) {
        return first;
    }

    return p.attachNodeBounds(new CommaExpression(expressions), first.firstToken, expressions[expressions.length - 1]?.lastToken ?? p.getLastReadToken());
}

export function parseAssignment(p: Parser, allowChain: boolean = true): Expr {
    const arrowFunction = tryParseArrowFunctionExpression(p);
    if (arrowFunction) {
        return arrowFunction;
    }

    const left = parseConditional(p, allowChain);
    const token = p.peek();

    if (token?.type === TokenType.SYMBOL && ASSIGNMENT_OPERATORS.includes(token.value as AssignmentOperator)) {
        checkTopicWrite(p, left, token);
        p.advance();
        const right = parseAssignment(p);
        return p.attachNodeBounds(new AssignmentExpression(token.value as AssignmentOperator, left, right), left.firstToken, right.lastToken ?? p.getLastReadToken());
    }

    return left;
}

function chain(p: Parser, receiver: Expr): ChainExpression {
    const operations: Expr[] = [];
    while (p.is("..")) {
        const chainToken = p.advance()!;
        const property = p.tryParsePrivateIdentifierToken() ?? p.advance();
        if (property?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected identifier after '..'", p.tokenAt(property ?? chainToken));
        }
        const member = p.attachNodeBounds(new MemberExpression(receiver, p.buildIdentifierFromToken(property), false), chainToken, property);
        let operation = postfix(p, member);
        const assignmentToken = p.peek();
        if (
            assignmentToken?.type === TokenType.SYMBOL &&
            ASSIGNMENT_OPERATORS.includes(assignmentToken.value as AssignmentOperator)
        ) {
            p.advance();
            const right = parseAssignment(p, false);
            operation = p.attachNodeBounds(new AssignmentExpression(assignmentToken.value as AssignmentOperator, operation, right), chainToken, right.lastToken ?? p.getLastReadToken());
        }
        operations.push(operation);
    }
    return p.attachNodeBounds(new ChainExpression(receiver, operations), receiver.firstToken, operations[operations.length - 1]?.lastToken ?? receiver.lastToken);
}
