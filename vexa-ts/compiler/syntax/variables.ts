import { TokenType } from "../lexer/tokenizer";
import {
    type Expr, type Identifier, ReturnStatement, VarDeclarator, VarStatement, type VariableDeclarationKind
} from "./ast";
import { binding } from "./bindingPatterns";
import { parseAssignment } from "./expression";
import { propertyAccessors, tryParseExtensionPropertyHead } from "./extensionProperties";
import type { Parser } from "./parser";
import { typeAnnotation, typeParameters } from "./types";

export function variable(p: Parser): VarStatement {
    const declarationKeyword = p.advance();
    if (
        declarationKeyword?.type !== TokenType.IDENTIFIER ||
        !p.canStartVariable(declarationKeyword.value)
    ) {
        p.fail("Expected variable declaration statement", p.tokenAt(declarationKeyword));
    }

    let uncheckedInitialization = false;
    if (
        declarationKeyword.value === "var" &&
        p.is("!")
    ) {
        p.advance();
        uncheckedInitialization = true;
    }

    // Leading type parameters introduce a generic extension property, e.g.
    // `val <T> Array<T>.doubledLength => length * 2`. A regular variable
    // declaration can never begin with `<`, so their presence forces the
    // extension-property form.
    const leadingTypeParameters = typeParameters(p);
    const extensionHead = tryParseExtensionPropertyHead(p);
    if (extensionHead) {
        const statement: VarStatement = new VarStatement(declarationKeyword.value as VariableDeclarationKind, extensionHead.name, undefined, undefined, extensionHead.receiverType);
        const receiverTypeArguments: Identifier[] | undefined = extensionHead.receiverTypeArguments;
        if (receiverTypeArguments && receiverTypeArguments.length > 0) {
            statement.receiverTypeArguments = receiverTypeArguments;
        }
        if (leadingTypeParameters.length > 0) {
            statement.typeParameters = leadingTypeParameters;
        }
        if (extensionHead.typeAnnotation) {
            statement.typeAnnotation = extensionHead.typeAnnotation;
        }

        const nextToken = p.peek();
        if (nextToken?.type === TokenType.SYMBOL && nextToken.value === "=>") {
            const initializer = p.parseExpressionBodyAsBlock().body[0];
            if (!(initializer instanceof ReturnStatement) || !initializer.expression) {
                p.fail("Expected expression body after '=>'", p.tokenAt(nextToken));
            }
            statement.initializer = (initializer as ReturnStatement).expression!;
            return p.attachNodeBounds(
                statement,
                declarationKeyword,
                statement.initializer?.lastToken ?? p.getLastReadToken() ?? declarationKeyword
            );
        }
        if (nextToken?.type === TokenType.SYMBOL && nextToken.value === "{") {
            statement.accessors = propertyAccessors(p, extensionHead.name, extensionHead.typeAnnotation);
            return p.attachNodeBounds(
                statement,
                declarationKeyword,
                p.getLastReadToken() ?? declarationKeyword
            );
        }
        p.fail("Expected '=>' or '{' after extension property declaration", p.tokenAt(nextToken));
    }
    if (leadingTypeParameters.length > 0) {
        p.fail("Expected an extension property declaration after type parameters", p.tokenAt());
    }

    const declarations: VarDeclarator[] = [];

    while (p.tokens.hasMore) {
        declarations.push(variableDeclarator(p));

        const separator = p.peek();
        if (!(separator?.type === TokenType.SYMBOL && separator.value === ",")) {
            break;
        }
        p.advance();
    }

    if (declarations.length === 0) {
        p.fail("Expected identifier after variable declaration keyword", p.tokenAt());
    }

    const firstDeclaration = declarations[0] as VarDeclarator;

    const statement: VarStatement = new VarStatement(declarationKeyword.value as VariableDeclarationKind, firstDeclaration.name);
    if (uncheckedInitialization) {
        statement.uncheckedInitialization = true;
    }
    if (firstDeclaration.typeAnnotation) {
        statement.typeAnnotation = firstDeclaration.typeAnnotation;
    }
    if (firstDeclaration.initializer) {
        statement.initializer = firstDeclaration.initializer;
    }
    if (firstDeclaration.delegate) {
        statement.delegate = firstDeclaration.delegate;
    }
    if (declarations.length > 1) {
        statement.declarations = declarations;
    }
    return p.attachNodeBounds(statement, declarationKeyword, p.getLastReadToken() ?? declarationKeyword);
}

function variableDeclarator(p: Parser): VarDeclarator {
    const firstToken = p.peek();
    const name = binding(p);

    let annotation: Identifier | undefined;
    const maybeColon = p.peek();
    if (maybeColon?.type === TokenType.SYMBOL && maybeColon.value === ":") {
        p.advance();
        annotation = typeAnnotation(p);
    }

    let initializer: Expr | undefined;
    let delegate: Expr | undefined;
    const maybeEqualsOrBy = p.peek();
    if (maybeEqualsOrBy?.type === TokenType.SYMBOL && maybeEqualsOrBy.value === "=") {
        p.advance();
        initializer = parseAssignment(p);
    } else if (maybeEqualsOrBy?.type === TokenType.IDENTIFIER && maybeEqualsOrBy.value === "by") {
        p.advance();
        delegate = parseAssignment(p);
    }

    const declarator: VarDeclarator = new VarDeclarator(name);
    if (annotation) {
        declarator.typeAnnotation = annotation;
    }
    if (initializer) {
        declarator.initializer = initializer;
    }
    if (delegate) {
        declarator.delegate = delegate;
    }

    return p.attachNodeBounds(declarator, firstToken, p.getLastReadToken() ?? firstToken);
}

export function parseDeclareVariableStatement(p: Parser): VarStatement {
    const declareKeyword = p.advance();
    if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
        p.fail("Expected 'declare' before variable declaration", p.tokenAt(declareKeyword));
    }

    const variableKeyword = p.peek();
    if (variableKeyword?.type !== TokenType.IDENTIFIER || !p.canStartVariable(variableKeyword.value)) {
        p.fail("Expected variable declaration keyword after 'declare'", p.tokenAt(variableKeyword));
    }

    const statement = variable(p);
    statement.declared = true;

    const maybeSemicolon = p.peek();
    if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
        p.advance();
    }

    return p.attachNodeBounds(statement, declareKeyword, p.getLastReadToken() ?? declareKeyword);
}
