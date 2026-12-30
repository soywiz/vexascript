import { hasLineBreakBetween, isEofToken } from "../lexer/tokenHelpers";
import { type Token, TokenType } from "../lexer/tokenizer";
import {
    ArrowFunctionExpression, BlockStatement, type Expr, ExprStatement, FunctionParameter, Identifier,
    ObjectLiteral, ObjectProperty, ReturnStatement, type Statement
} from "./ast";
import { binding } from "./bindingPatterns";
import { object, objectMethodModifier } from "./object";
import { type Parser, rethrowUnlessParseError } from "./parser";
import { typeAnnotation } from "./types";

export function trailingLambda(p: Parser, modifier?: "async" | "sync"): ArrowFunctionExpression {
    if (modifier) {
        p.advance();
    }
    const lambda = parseBraceLambdaExpression(p);
    if (modifier === "async") {
        lambda.async = true;
    } else if (modifier === "sync") {
        lambda.sync = true;
    }
    return lambda;
}

export function tailLambdaModifier(p: Parser): "async" | "sync" | undefined {
    const modifier = p.peek();
    const openBrace = p.peek(1);
    if (
        modifier?.type !== TokenType.IDENTIFIER ||
        (modifier.value !== "async" && modifier.value !== "sync") ||
        openBrace?.type !== TokenType.SYMBOL ||
        openBrace.value !== "{" ||
        hasLineBreakBetween(modifier, openBrace)
    ) {
        return undefined;
    }
    return modifier.value;
}

export function parseBraceLambdaExpression(p: Parser, implicitParameterName: string | null = "it"): ArrowFunctionExpression {
    const openBrace = p.peek();
    if (!(openBrace?.type === TokenType.SYMBOL && openBrace.value === "{")) {
        p.fail("Expected '{' to start tail lambda", p.tokenAt(openBrace));
    }
    p.advance();
    return braceLambda(p, openBrace, implicitParameterName);
}

function braceLambda(p: Parser, openBrace: Token, implicitParameterName: string | null = "it"): ArrowFunctionExpression {
    const explicitParametersStart = p.tokens.offset;
    const explicitParameters: FunctionParameter[] = [];
    let hasExplicitParameterArrow = false;
    const firstExplicitParameter = p.peek();
    if (
        firstExplicitParameter?.type === TokenType.IDENTIFIER ||
        (firstExplicitParameter?.type === TokenType.SYMBOL &&
            (firstExplicitParameter.value === "{" || firstExplicitParameter.value === "["))
    ) {
        try {
            while (p.tokens.hasMore) {
                const parameterToken = p.peek();
                if (!parameterToken || !(
                    parameterToken.type === TokenType.IDENTIFIER ||
                    (parameterToken.type === TokenType.SYMBOL &&
                        (parameterToken.value === "{" || parameterToken.value === "["))
                )) {
                    break;
                }
                const parameterName = binding(p);
                let parameterOptional = false;
                if (p.take("?")) {
                    parameterOptional = true;
                }
                let parameterTypeAnnotation: Identifier | undefined;
                if (p.take(":")) {
                    parameterTypeAnnotation = typeAnnotation(p);
                }

                const parameter: FunctionParameter = new FunctionParameter(parameterName);
                if (parameterOptional) {
                    parameter.optional = true;
                }
                if (parameterTypeAnnotation) {
                    parameter.typeAnnotation = parameterTypeAnnotation;
                }
                explicitParameters.push(
                    p.attachNodeBounds(
                        parameter,
                        parameterToken,
                        p.getLastReadToken() ?? parameterToken
                    )
                );
                const separator = p.peek();
                if (!(separator?.type === TokenType.SYMBOL && separator.value === ",")) {
                    break;
                }
                p.advance();
            }

            const maybeArrow = p.peek();
            if (maybeArrow?.type === TokenType.SYMBOL && maybeArrow.value === "->" && explicitParameters.length > 0) {
                hasExplicitParameterArrow = true;
                p.advance();
            } else {
                p.rewind(explicitParametersStart);
            }
        } catch {
            explicitParameters.length = 0;
            p.rewind(explicitParametersStart);
        }
    }

    const statements: Statement[] = [];
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (isEofToken(token)) {
            p.fail("Expected '}' to close tail lambda", p.tokenAt(openBrace), "block");
        }

        if (token?.type === TokenType.SYMBOL && token.value === "}") {
            p.advance();
            break;
        }

        p.listStatement(statements, "block");
    }

    const blockStatements = applyImplicitTailLambdaReturn(p, statements);
    const block = p.attachNodeBounds(
        new BlockStatement(blockStatements),
        openBrace,
        p.getLastReadToken() ?? openBrace
    );
    let parameters: FunctionParameter[];
    if (hasExplicitParameterArrow) {
        parameters = explicitParameters;
    } else if (implicitParameterName) {
        const identifier = p.attachNodeBounds(
            new Identifier(implicitParameterName),
            openBrace,
            openBrace
        );
        const parameter = p.attachNodeBounds(
            new FunctionParameter(identifier),
            openBrace,
            openBrace
        );
        parameters = [parameter];
    } else {
        parameters = [];
    }
    if (block.body.length === 1 && block.body[0] instanceof ExprStatement) {
        const expressionBody = (block.body[0] as ExprStatement).expression;
        return p.attachNodeBounds(
            new ArrowFunctionExpression(expressionBody, parameters),
            openBrace,
            block.lastToken ?? p.getLastReadToken() ?? openBrace
        );
    }
    return p.attachNodeBounds(
        new ArrowFunctionExpression(block, parameters),
        openBrace,
        block.lastToken ?? p.getLastReadToken() ?? openBrace
    );
}

function startsBraceObject(p: Parser): boolean {
    const first = p.peek();
    if (!first) {
        return false;
    }
    if (first.type === TokenType.SYMBOL) {
        return first.value === "}" || first.value === "..." || first.value === "[";
    }
    if (first.type !== TokenType.IDENTIFIER && first.type !== TokenType.STRING && first.type !== TokenType.NUMBER) {
        return false;
    }
    if (objectMethodModifier(p)) return true;
    const second = p.peek(1);
    return second?.type === TokenType.SYMBOL && [":", ",", "(", "<", "}"].includes(second.value);
}

export function braceExpression(p: Parser, openBrace: Token): Expr {
    if (startsBraceObject(p)) {
        const checkpoint = p.tokens.offset;
        try {
            const objectLiteral = object(p, openBrace);
            if (
                p.language === "vexa" &&
                !objectLiteral.trailingComma &&
                objectLiteral.properties.length === 1 &&
                objectLiteral.properties[0] instanceof ObjectProperty &&
                (objectLiteral.properties[0] as ObjectProperty).shorthand &&
                (objectLiteral.properties[0] as ObjectProperty).key instanceof Identifier
            ) {
                p.rewind(checkpoint);
                const lambda = braceLambda(p, openBrace, null);
                lambda.contextualObjectLiteral = objectLiteral;
                return lambda;
            }
            return objectLiteral;
        } catch (error) {
            p.rewind(checkpoint);
            rethrowUnlessParseError(error);
        }
    }
    return braceLambda(p, openBrace);
}

function applyImplicitTailLambdaReturn(p: Parser, statements: Statement[]): Statement[] {
    if (statements.length <= 1) {
        return statements;
    }
    const lastStatement = statements[statements.length - 1];
    if (!(lastStatement instanceof ExprStatement)) {
        return statements;
    }
    const returnStatement = p.attachNodeBounds(
        new ReturnStatement((lastStatement as ExprStatement).expression),
        lastStatement.firstToken ?? (lastStatement as ExprStatement).expression.firstToken,
        lastStatement.lastToken ?? (lastStatement as ExprStatement).expression.lastToken
    );
    return [...statements.slice(0, -1), returnStatement];
}

export function parseCallLambdaArgument(p: Parser, modifier?: "async" | "sync"): ArrowFunctionExpression {
    const shorthand = !modifier && p.peek(1)?.type === TokenType.IDENTIFIER && p.peek(2)?.value === "}";
    const lambda = trailingLambda(p, modifier);
    if (shorthand && lambda.body instanceof Identifier) {
        const identifier = lambda.body;
        lambda.contextualObjectLiteral = new ObjectLiteral([new ObjectProperty(identifier, identifier, undefined, true)]);
    }
    return lambda;
}

export function looksLikeCallLambdaArgument(p: Parser): boolean {
    if (!(p.is("{"))) {
        return false;
    }
    const first = p.peek(1);
    const second = p.peek(2);
    if (p.language === "vexa" && first?.type === TokenType.IDENTIFIER) {
        if (first.value === "it" && !(second?.type === TokenType.SYMBOL && second.value === ":")) return true;
        if (second?.type === TokenType.SYMBOL && second.value === "}") return true;
    }
    let nestedDelimiters = 0;
    for (let index = 1; ; index += 1) {
        const token = p.peek(index);
        if (!token || token.type === TokenType.END_OF_FILE) return false;
        if (token.type !== TokenType.SYMBOL) continue;
        if (token.value === "(" || token.value === "[" || token.value === "{") {
            nestedDelimiters += 1;
            continue;
        }
        if (token.value === ")" || token.value === "]" || token.value === "}") {
            if (nestedDelimiters === 0) return false;
            nestedDelimiters -= 1;
            continue;
        }
        if (token.value === "->" && nestedDelimiters === 0) return true;
    }
}
