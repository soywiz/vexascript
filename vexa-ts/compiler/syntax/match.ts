import { type Token, TokenType } from "../lexer/tokenizer";
import {
    ArrowFunctionExpression, BlockStatement, BooleanLiteral, CallExpression, type Expr, FunctionParameter,
    Identifier, IfStatement, type Statement
} from "./ast";
import { buildBinary, parseBinaryExpression } from "./expression";
import { matchPreviewBindings } from "./matchPreview";
import type { Parser } from "./parser";
import { containsIdentifier } from "./traversal";

export function pattern(p: Parser, allowBindings = false): Expr {
    p.matcherPatternDepth += 1;
    if (allowBindings) p.matcherBindingDepth += 1;
    try {
        return parseBinaryExpression(p);
    } finally {
        if (allowBindings) p.matcherBindingDepth -= 1;
        p.matcherPatternDepth -= 1;
    }
}

export function startsMatchArm(p: Parser, subjectPattern = false): boolean {
    const startOffset = p.tokens.offset;
    const first = p.peek();
    if (first?.type === TokenType.IDENTIFIER && (first.value === "else" || first.value === "default")) {
        return true;
    }
    try {
        let explicitWhen = false;
        if (first?.type === TokenType.IDENTIFIER && first.value === "when") {
            explicitWhen = true;
            p.advance();
        }
        if (subjectPattern) {
            pattern(p, true);
        } else {
            p.parseExpressionOrThrow();
        }
        const delimiter = p.peek();
        return delimiter?.type === TokenType.SYMBOL && delimiter.value === (explicitWhen ? ":" : "->");
    } catch {
        return false;
    } finally {
        p.rewind(startOffset);
    }
}

export function match(p: Parser, matchKeyword: Token): Expr {
    let subject: Expr | undefined;
    if (p.take("(")) {
        subject = p.parseExpressionOrThrow();
        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after match subject", p.tokenAt(closeParen));
        }
    }

    const openBrace = p.advance();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        p.fail("Expected '{' after 'match'", p.tokenAt(openBrace));
    }

    const arms: Array<{
        condition?: Expr;
        body: Statement;
        defaultKeyword?: "else" | "default";
        explicitWhen?: boolean;
        delimiter: "->" | ":";
    }> = [];
    let hasDefault = false;
    let closeBrace: Token | undefined;

    while (p.tokens.hasMore) {
        const next = p.peek();
        if (next?.type === TokenType.SYMBOL && next.value === "}") {
            closeBrace = p.advance();
            break;
        }
        if (next?.type === TokenType.SYMBOL && next.value === ";") {
            p.advance();
            continue;
        }
        if (hasDefault) {
            p.fail("The 'else' or 'default' match arm must be last", p.tokenAt(next));
        }

        const armStart = p.peek();
        let condition: Expr | undefined;
        let defaultKeyword: "else" | "default" | undefined;
        let explicitWhen = false;
        if (
            armStart?.type === TokenType.IDENTIFIER &&
            (armStart.value === "else" || armStart.value === "default")
        ) {
            hasDefault = true;
            defaultKeyword = armStart.value as "else" | "default";
            p.advance();
        } else {
            if (armStart?.type === TokenType.IDENTIFIER && armStart.value === "when") {
                explicitWhen = true;
                p.advance();
            }
            condition = subject
                ? pattern(p, true)
                : p.parseExpressionOrThrow();
        }

        const delimiterToken = p.advance();
        const delimiter = delimiterToken?.type === TokenType.SYMBOL &&
            (delimiterToken.value === "->" || delimiterToken.value === ":")
            ? delimiterToken.value as "->" | ":"
            : undefined;
        if (!delimiter) {
            p.fail("Expected '->' or ':' after match condition", p.tokenAt(delimiterToken));
        }
        if (condition !== undefined && delimiter === "->" && explicitWhen) {
            p.fail("Match arms using '->' must omit 'when'", p.tokenAt(delimiterToken));
        }
        if (condition !== undefined && delimiter === ":" && !explicitWhen) {
            p.fail("Match arms using ':' require 'when'", p.tokenAt(delimiterToken));
        }

        const statements: Statement[] = [];
        const bodyStart = p.peek();
        if (bodyStart?.type === TokenType.SYMBOL && bodyStart.value === "{") {
            statements.push(p.block());
        } else {
            while (p.tokens.hasMore) {
                if (subject) p.subjectMatchArmBodyDepth += 1;
                let statement: Statement;
                try {
                    statement = p.parseStatementOrThrow();
                } finally {
                    if (subject) p.subjectMatchArmBodyDepth -= 1;
                }
                statements.push(statement);
                const previousToken = p.tokens.offset > 0
                    ? p.tokens.items[p.tokens.offset - 1]
                    : undefined;
                const following = p.peek();
                if (
                    following?.type === TokenType.SYMBOL && following.value === "}" ||
                    startsMatchArm(p, subject !== undefined)
                ) {
                    break;
                }
                p.endStatement("block", previousToken, statement);
                if (following?.value === ";" && (p.peek()?.value === "}" || startsMatchArm(p, subject !== undefined))) {
                    break;
                }
            }
        }

        if (statements.length === 0) {
            p.fail(`Expected a statement after '${delimiter}'`, p.tokenAt(delimiterToken));
        }
        const body = statements.length === 1
            ? statements[0]!
            : p.attachNodeBounds(
                new BlockStatement(statements),
                statements[0]!.firstToken ?? delimiterToken,
                statements[statements.length - 1]!.lastToken ?? p.getLastReadToken() ?? delimiterToken
            );
        arms.push(condition === undefined
            ? { body, defaultKeyword: defaultKeyword!, delimiter }
            : { condition, body, explicitWhen, delimiter });

        const previousToken = p.tokens.offset > 0
            ? p.tokens.items[p.tokens.offset - 1]
            : undefined;
        const following = p.peek();
        if (following?.type === TokenType.SYMBOL && following.value === ";") {
            p.advance();
        } else if (
            !(following?.type === TokenType.SYMBOL && following.value === "}") &&
            !startsMatchArm(p, subject !== undefined)
        ) {
            p.endStatement("block", previousToken, body);
        }
    }

    if (!closeBrace) {
        p.fail("Expected '}' to close match expression", p.tokenAt(openBrace), "block");
    }
    if (arms.length === 0) {
        p.fail("Expected at least one arm in match expression", p.tokenAt(openBrace));
    }

    let subjectName = subject instanceof Identifier ? subject.name : "__vexa_match_subject";
    if (subject && !(subject instanceof Identifier)) {
        let suffix = 0;
        while (containsIdentifier(subject, subjectName) || arms.some((arm) =>
            (arm.condition && containsIdentifier(arm.condition, subjectName)) || containsIdentifier(arm.body, subjectName))) {
            subjectName = "__vexa_match_subject_" + suffix++;
        }
    }
    const subjectIdentifier = (): Identifier => new Identifier(subjectName);
    let fallback: Statement | undefined;
    let expression: Expr | undefined;
    for (let index = arms.length - 1; index >= 0; index -= 1) {
        const arm = arms[index]!;
        if (arm.condition === undefined) {
            fallback = arm.body;
            continue;
        }
        const loweredCondition = subject
            ? buildBinary(p, "is", arm.condition.firstToken ?? matchKeyword, subjectIdentifier(), arm.condition)
            : arm.condition;
        const loweredBody = subject
            ? matchPreviewBindings(arm.condition, subjectIdentifier(), arm.body)
            : arm.body;
        expression = p.attachNodeBounds(
            new IfStatement(loweredCondition, loweredBody, expression ?? fallback),
            loweredCondition.firstToken,
            (expression ?? fallback)?.lastToken ?? p.getLastReadToken() ?? loweredCondition.lastToken
        );
    }
    const loweredExpression = expression ?? new IfStatement(new BooleanLiteral(true), fallback!);
    if (!subject) {
        const lowered = p.attachNodeBounds(loweredExpression, matchKeyword, closeBrace);
        lowered.matchSyntax = { arms };
        return lowered;
    }
    if (subject instanceof Identifier) {
        const lowered = p.attachNodeBounds(loweredExpression, matchKeyword, closeBrace);
        lowered.matchSyntax = { subject, arms };
        return lowered;
    }

    const parameterName = p.attachNodeBounds(subjectIdentifier(), matchKeyword, matchKeyword);
    const parameter = p.attachNodeBounds(new FunctionParameter(parameterName), matchKeyword, matchKeyword);
    const arrow = p.attachNodeBounds(
        new ArrowFunctionExpression(loweredExpression, [parameter]),
        matchKeyword,
        closeBrace
    );
    const call = new CallExpression(arrow, [subject]);
    call.matchSubjectLowering = true;
    const lowered = p.attachNodeBounds(call, matchKeyword, closeBrace);
    lowered.matchSyntax = { subject, arms };
    return lowered;
}
