import { hasLineBreakBetween, isEofToken } from "../lexer/tokenHelpers";
import { TokenType } from "../lexer/tokenizer";
import {
    ArrayLiteral, type BindingName, type BlockStatement, BreakStatement, CatchClause, ContinueStatement,
    DebuggerStatement, DeferStatement, DoWhileStatement, type Expr, ExprStatement, ForStatement, Identifier,
    IfStatement, LabeledStatement, MemberExpression, ObjectLiteral, ReturnStatement, type Statement,
    SwitchCase, SwitchStatement, ThrowStatement, TryStatement, VarStatement, WhileStatement, WithStatement
} from "./ast";
import { binding } from "./bindingPatterns";
import { afterGroup, assignmentPattern, parseAssignment, parsePostfix } from "./expression";
import type { Parser } from "./parser";
import { typeAnnotation } from "./types";
import { variable } from "./variables";

// Stop before the loop separator. Ordinary expression parsing treats
// `in` as a binary operator, including after a member or index access.
function startsForTarget(p: Parser): boolean {
    let i = p.tokens.offset;
    const first = p.tokens.items[i];
    if (first?.type === TokenType.IDENTIFIER) i++;
    else if (first?.type !== TokenType.SYMBOL || !["{", "[", "("].includes(first.value)) return false;
    while (i >= 0) {
        const token = p.tokens.items[i];
        if (token?.type === TokenType.IDENTIFIER) return token.value === "in" || token.value === "of";
        if (token?.type !== TokenType.SYMBOL) return false;
        if (token.value === "." && p.tokens.items[i + 1]?.type === TokenType.IDENTIFIER) i += 2;
        else if (token.value === "[") i = afterGroup(p, i, "]");
        else if (token.value === "(") i = afterGroup(p, i, ")");
        else if (token.value === "{") i = afterGroup(p, i, "}");
        else return false;
    }
    return false;
}

export function parseWhileStatement(p: Parser): WhileStatement {
    const whileKeyword = p.advance();
    if (whileKeyword?.type !== TokenType.IDENTIFIER || whileKeyword.value !== "while") {
        p.fail("Expected 'while' statement", p.tokenAt(whileKeyword));
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'while'", p.tokenAt(openParen));
    }

    const condition = p.parseExpressionOrThrow();

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after while condition", p.tokenAt(closeParen));
    }

    const body = p.parseStatementOrThrow();
    return p.attachNodeBounds(new WhileStatement(condition, body), whileKeyword, p.getLastReadToken() ?? whileKeyword);
}

export function parseWithStatement(p: Parser): WithStatement {
    const withKeyword = p.advance();
    if (withKeyword?.type !== TokenType.IDENTIFIER || withKeyword.value !== "with") {
        p.fail("Expected 'with' statement", p.tokenAt(withKeyword));
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'with'", p.tokenAt(openParen));
    }

    const object = p.parseExpressionOrThrow();

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after with object expression", p.tokenAt(closeParen));
    }

    const body = p.parseStatementOrThrow();
    return p.attachNodeBounds(new WithStatement(object, body), withKeyword, p.getLastReadToken() ?? withKeyword);
}

export function parseDoWhileStatement(p: Parser): DoWhileStatement {
    const doKeyword = p.advance();
    if (doKeyword?.type !== TokenType.IDENTIFIER || doKeyword.value !== "do") {
        p.fail("Expected 'do' statement", p.tokenAt(doKeyword));
    }

    const body = p.parseStatementOrThrow();

    const whileKeyword = p.advance();
    if (whileKeyword?.type !== TokenType.IDENTIFIER || whileKeyword.value !== "while") {
        p.fail("Expected 'while' after do-statement body", p.tokenAt(whileKeyword));
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'while'", p.tokenAt(openParen));
    }

    const condition = p.parseExpressionOrThrow();

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after do-while condition", p.tokenAt(closeParen));
    }

    return p.attachNodeBounds(new DoWhileStatement(body, condition), doKeyword, p.getLastReadToken() ?? doKeyword);
}

export function forStatement(p: Parser, comprehensionBody: boolean = false): ForStatement {
    const forKeyword = p.advance();
    if (forKeyword?.type !== TokenType.IDENTIFIER || forKeyword.value !== "for") {
        p.fail("Expected 'for' statement", p.tokenAt(forKeyword));
    }

    let awaitModifier = false;
    if (p.is("await")) {
        awaitModifier = true;
        p.advance();
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'for'", p.tokenAt(openParen));
    }

    let initializer: VarStatement | Expr | undefined;
    if (!(p.is(";"))) {
        if (p.startsVariable()) {
            initializer = variable(p);
        } else if (startsForTarget(p)) {
            const token = p.peek()!;
            initializer = token.value === "{" || token.value === "["
                ? assignmentPattern(p, p.advance()!)
                : parsePostfix(p);
        } else {
            initializer = p.parseExpressionOrThrow();
        }
    }

    const maybeIterationKeyword = p.peek();
    if (
        maybeIterationKeyword?.type === TokenType.IDENTIFIER &&
        (maybeIterationKeyword.value === "in" || maybeIterationKeyword.value === "of")
    ) {
        if (!initializer) {
            p.fail(
                "Expected iterator declaration before for-in/of keyword",
                p.tokenAt(maybeIterationKeyword)
            );
        }

        if (initializer instanceof VarStatement) {
            const iteratorDeclaration = initializer as VarStatement;
            if (iteratorDeclaration.declarations && iteratorDeclaration.declarations.length > 1) {
                p.fail("for-in/of supports a single iterator declaration", iteratorDeclaration.firstToken);
            }
            if (iteratorDeclaration.initializer) {
                p.fail("for-in/of iterator declaration cannot have an initializer", iteratorDeclaration.firstToken);
            }
        } else {
            if (p.language === "vexa" && !(initializer instanceof Identifier || initializer instanceof MemberExpression ||
                initializer instanceof ObjectLiteral || initializer instanceof ArrayLiteral)) {
                p.fail("Expected identifier iterator in VexaScript for-in/of statement", initializer.firstToken);
            }
        }

        p.advance();
        const iterable = p.parseExpressionOrThrow();

        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after for-in/of iterable expression", p.tokenAt(closeParen));
        }

        let body: Statement;
        if (comprehensionBody) {
            p.arrayComprehensionBodyDepth += 1;
            try {
                const expression = parseAssignment(p);
                body = p.attachNodeBounds(
                    new ExprStatement(expression),
                    expression.firstToken,
                    expression.lastToken
                );
            } finally {
                p.arrayComprehensionBodyDepth -= 1;
            }
        } else {
            body = p.parseStatementOrThrow();
        }
        return p.attachNodeBounds(new ForStatement(
            body,
            awaitModifier || undefined,
            maybeIterationKeyword.value as "in" | "of",
            initializer,
            iterable
        ), forKeyword, p.getLastReadToken() ?? forKeyword);
    }

    const firstSemicolon = p.advance();
    if (firstSemicolon?.type !== TokenType.SYMBOL || firstSemicolon.value !== ";") {
        p.fail("Expected ';' after for initializer", p.tokenAt(firstSemicolon));
    }

    let condition: Expr | undefined;
    if (!(p.is(";"))) {
        condition = p.parseExpressionOrThrow();
    }

    const secondSemicolon = p.advance();
    if (secondSemicolon?.type !== TokenType.SYMBOL || secondSemicolon.value !== ";") {
        p.fail("Expected ';' after for condition", p.tokenAt(secondSemicolon));
    }

    let update: Expr | undefined;
    if (!(p.is(")"))) {
        update = p.parseExpressionOrThrow();
    }

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after for update", p.tokenAt(closeParen));
    }

    const body = p.parseStatementOrThrow();
    const statement: ForStatement = new ForStatement(body, awaitModifier || undefined);
    if (initializer) {
        statement.initializer = initializer;
    }
    if (condition) {
        statement.condition = condition;
    }
    if (update) {
        statement.update = update;
    }

    return p.attachNodeBounds(statement, forKeyword, p.getLastReadToken() ?? forKeyword);
}

export function parseIfStatement(p: Parser): IfStatement {
    const ifKeyword = p.advance();
    if (ifKeyword?.type !== TokenType.IDENTIFIER || ifKeyword.value !== "if") {
        p.fail("Expected 'if' statement", p.tokenAt(ifKeyword));
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'if'", p.tokenAt(openParen));
    }

    const condition = p.parseExpressionOrThrow();

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after if condition", p.tokenAt(closeParen));
    }

    const thenBranch = branchStatement(p);
    let elseBranch: Statement | undefined;
    if (
        p.is(";") &&
        p.is("else", 1)
    ) {
        p.advance();
    }
    if (p.take("else")) {
        elseBranch = branchStatement(p);
    }

    const statement: IfStatement = new IfStatement(condition, thenBranch);
    if (elseBranch) {
        statement.elseBranch = elseBranch;
    }
    return p.attachNodeBounds(statement, ifKeyword, p.getLastReadToken() ?? ifKeyword);
}

function branchStatement(p: Parser): Statement {
    if (p.arrayComprehensionBodyDepth === 0 && p.arrayLiteralElementDepth === 0) {
        return p.parseStatementOrThrow();
    }
    const token = p.peek();
    if (token?.type === TokenType.SYMBOL && token.value === "{") {
        const previousDepth = p.arrayComprehensionBodyDepth;
        const previousArrayElementDepth = p.arrayLiteralElementDepth;
        p.arrayComprehensionBodyDepth = 0;
        p.arrayLiteralElementDepth = 0;
        try {
            return p.parseStatementOrThrow();
        } finally {
            p.arrayComprehensionBodyDepth = previousDepth;
            p.arrayLiteralElementDepth = previousArrayElementDepth;
        }
    }
    const expression = parseAssignment(p);
    return p.attachNodeBounds(
        new ExprStatement(expression),
        expression.firstToken,
        expression.lastToken
    );
}

export function switchStatement(p: Parser): SwitchStatement {
    const switchKeyword = p.advance();
    if (switchKeyword?.type !== TokenType.IDENTIFIER || switchKeyword.value !== "switch") {
        p.fail("Expected 'switch' statement", p.tokenAt(switchKeyword));
    }

    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after 'switch'", p.tokenAt(openParen));
    }

    const discriminant = p.parseExpressionOrThrow();

    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after switch discriminant", p.tokenAt(closeParen));
    }

    const openBrace = p.advance();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        p.fail("Expected '{' to start switch body", p.tokenAt(openBrace));
    }

    const cases: SwitchCase[] = [];
    let currentCase: SwitchCase | undefined;

    while (p.tokens.hasMore) {
        const token = p.peek();
        if (isEofToken(token)) {
            p.fail("Expected '}' to close switch statement", p.tokenAt(openBrace), "switch");
        }

        if (token?.type === TokenType.SYMBOL && token.value === "}") {
            p.advance();
            return p.attachNodeBounds(new SwitchStatement(discriminant, cases), switchKeyword, p.getLastReadToken() ?? switchKeyword);
        }

        if (token?.type === TokenType.SYMBOL && token.value === ";") {
            p.advance();
            continue;
        }

        if (token?.type === TokenType.IDENTIFIER && token.value === "case") {
            const caseKeyword = p.advance();
            const test = p.parseExpressionOrThrow();
            const colon = p.advance();
            if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                p.fail("Expected ':' after switch case expression", p.tokenAt(colon));
            }

            const branch = p.attachNodeBounds(new SwitchCase([], test), caseKeyword, p.getLastReadToken() ?? caseKeyword);
            cases.push(branch);
            currentCase = branch;
            continue;
        }

        if (token?.type === TokenType.IDENTIFIER && token.value === "default") {
            const defaultKeyword = p.advance();
            const colon = p.advance();
            if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                p.fail("Expected ':' after switch default", p.tokenAt(colon));
            }

            const branch = p.attachNodeBounds(new SwitchCase([]), defaultKeyword, p.getLastReadToken() ?? defaultKeyword);
            cases.push(branch);
            currentCase = branch;
            continue;
        }

        if (!currentCase) {
            p.fail("Expected 'case', 'default', or '}' in switch body", p.tokenAt(token), "switch");
        }

        p.listStatement(currentCase.consequent, "switch");
    }

    p.fail("Expected '}' to close switch statement", p.tokenAt(openBrace), "switch");
}

export function parseLabeledStatement(p: Parser): LabeledStatement {
    const labelToken = p.advance();
    if (labelToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected label identifier", p.tokenAt(labelToken));
    }

    const colon = p.advance();
    if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
        p.fail("Expected ':' after statement label", p.tokenAt(colon));
    }

    const body = p.parseStatementOrThrow();
    return p.attachNodeBounds(new LabeledStatement(p.buildIdentifierFromToken(labelToken), body), labelToken, p.getLastReadToken() ?? labelToken);
}

export function returnExpression(p: Parser): ReturnStatement {
    const returnKeyword = p.advance();
    if (returnKeyword?.type !== TokenType.IDENTIFIER || returnKeyword.value !== "return") {
        p.fail("Expected 'return' statement", p.tokenAt(returnKeyword));
    }

    const next = p.peek();
    if (!next) {
        return p.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
    }
    if (isEofToken(next)) {
        return p.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
    }
    if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
        return p.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
    }
    if (hasLineBreakBetween(returnKeyword, next)) {
        return p.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
    }

    return p.attachNodeBounds(new ReturnStatement(p.parseExpressionOrThrow()), returnKeyword, p.getLastReadToken() ?? returnKeyword);
}

export function parseContinueStatement(p: Parser): ContinueStatement {
    const continueKeyword = p.advance();
    if (continueKeyword?.type !== TokenType.IDENTIFIER || continueKeyword.value !== "continue") {
        p.fail("Expected 'continue' statement", p.tokenAt(continueKeyword));
    }
    const next = p.peek();
    if (next?.type === TokenType.IDENTIFIER && !hasLineBreakBetween(continueKeyword, next)) {
        const labelToken = p.advance()!;
        return p.attachNodeBounds(new ContinueStatement(p.buildIdentifierFromToken(labelToken)), continueKeyword, labelToken);
    }
    return p.attachNodeBounds(new ContinueStatement(), continueKeyword, continueKeyword);
}

export function parseBreakStatement(p: Parser): BreakStatement {
    const breakKeyword = p.advance();
    if (breakKeyword?.type !== TokenType.IDENTIFIER || breakKeyword.value !== "break") {
        p.fail("Expected 'break' statement", p.tokenAt(breakKeyword));
    }
    const next = p.peek();
    if (next?.type === TokenType.IDENTIFIER && !hasLineBreakBetween(breakKeyword, next)) {
        const labelToken = p.advance()!;
        return p.attachNodeBounds(new BreakStatement(p.buildIdentifierFromToken(labelToken)), breakKeyword, labelToken);
    }
    return p.attachNodeBounds(new BreakStatement(), breakKeyword, breakKeyword);
}

export function parseThrowStatement(p: Parser): ThrowStatement {
    const throwKeyword = p.advance();
    if (throwKeyword?.type !== TokenType.IDENTIFIER || throwKeyword.value !== "throw") {
        p.fail("Expected 'throw' statement", p.tokenAt(throwKeyword));
    }

    const next = p.peek();
    if (!next || isEofToken(next) || hasLineBreakBetween(throwKeyword, next)) {
        p.fail("Expected expression after 'throw'", p.tokenAt(next));
    }
    if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
        p.fail("Expected expression after 'throw'", p.tokenAt(next));
    }

    const expression = p.parseExpressionOrThrow();
    return p.attachNodeBounds(new ThrowStatement(expression), throwKeyword, p.getLastReadToken() ?? throwKeyword);
}

export function parseDeferStatement(p: Parser): DeferStatement {
    const deferKeyword = p.advance();
    if (deferKeyword?.type !== TokenType.IDENTIFIER || deferKeyword.value !== "defer") {
        p.fail("Expected 'defer' statement", p.tokenAt(deferKeyword));
    }

    const next = p.peek();
    if (!next || isEofToken(next) || hasLineBreakBetween(deferKeyword, next)) {
        p.fail("Expected expression after 'defer'", p.tokenAt(next));
    }
    if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
        p.fail("Expected expression after 'defer'", p.tokenAt(next));
    }

    const expression = p.parseExpressionOrThrow();
    return p.attachNodeBounds(new DeferStatement(expression), deferKeyword, p.getLastReadToken() ?? deferKeyword);
}

export function parseDebuggerStatement(p: Parser): DebuggerStatement {
    const debuggerKeyword = p.advance();
    if (debuggerKeyword?.type !== TokenType.IDENTIFIER || debuggerKeyword.value !== "debugger") {
        p.fail("Expected 'debugger' statement", p.tokenAt(debuggerKeyword));
    }
    return p.attachNodeBounds(new DebuggerStatement(), debuggerKeyword, debuggerKeyword);
}

export function tryStatement(p: Parser): TryStatement {
    const tryKeyword = p.advance();
    if (tryKeyword?.type !== TokenType.IDENTIFIER || tryKeyword.value !== "try") {
        p.fail("Expected 'try' statement", p.tokenAt(tryKeyword));
    }

    const tryBlock = p.block();

    let catchClause: CatchClause | undefined;
    if (p.is("catch")) {
        const catchKeyword = p.advance();
        let parameter: BindingName | undefined;
        let annotation: Identifier | undefined;
        if (p.take("(")) {
            parameter = binding(p);
            if (p.take(":")) {
                annotation = typeAnnotation(p);
            }
            const closeParen = p.advance();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                p.fail("Expected ')' after catch parameter", p.tokenAt(closeParen));
            }
        }

        const catchBody = p.block();
        catchClause = new CatchClause(catchBody, parameter, annotation);
        p.attachNodeBounds(catchClause, catchKeyword, catchBody.lastToken ?? p.getLastReadToken() ?? catchKeyword);
    }

    let finallyBlock: BlockStatement | undefined;
    if (p.take("finally")) {
        finallyBlock = p.block();
    }

    if (!catchClause && !finallyBlock) {
        p.fail("Expected 'catch' or 'finally' after try block", p.tokenAt());
    }

    const statement: TryStatement = new TryStatement(tryBlock);
    if (catchClause) {
        statement.catchClause = catchClause;
    }
    if (finallyBlock) {
        statement.finallyBlock = finallyBlock;
    }
    return p.attachNodeBounds(statement, tryKeyword, p.getLastReadToken() ?? tryKeyword);
}
