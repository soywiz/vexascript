import { isEofToken } from "../lexer/tokenHelpers";
import { type Token, TokenType } from "../lexer/tokenizer";
import {
    AnnotationStatement, BlockStatement, ClassStatement, EnumMember, EnumStatement, ExportStatement,
    type Expr, FunctionStatement, type Identifier, InterfaceStatement, NamespaceStatement, type Statement,
    StringLiteral, TypeAliasStatement, VarStatement
} from "./ast";
import { parseAssignment } from "./expression";
import type { Parser } from "./parser";

export function enumStatement(p: Parser, declared: boolean = false): EnumStatement {
    const startToken = p.peek();
    let isConstEnum = false;
    if (p.is("const")) {
        isConstEnum = true;
        p.advance();
    }

    const enumKeyword = p.advance();
    if (enumKeyword?.type !== TokenType.IDENTIFIER || enumKeyword.value !== "enum") {
        p.fail("Expected enum declaration statement", p.tokenAt(enumKeyword));
    }

    const enumNameToken = p.advance();
    if (enumNameToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected enum name after 'enum'", p.tokenAt(enumNameToken));
    }

    const openBrace = p.advance();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        p.fail("Expected '{' to start enum body", p.tokenAt(openBrace));
    }

    const members: EnumMember[] = [];
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (isEofToken(token)) {
            p.fail("Expected '}' to close enum body", p.tokenAt(openBrace), "block");
        }
        if (token?.type === TokenType.SYMBOL && token.value === "}") {
            p.advance();
            const statement: EnumStatement = new EnumStatement(p.buildIdentifierFromToken(enumNameToken), members);
            if (declared) {
                statement.declared = true;
            }
            if (isConstEnum) {
                statement.isConst = true;
            }
            return p.attachNodeBounds(statement, startToken ?? enumKeyword, p.getLastReadToken() ?? enumNameToken);
        }

        if (token?.type === TokenType.SYMBOL && (token.value === "," || token.value === ";")) {
            p.advance();
            continue;
        }

        const nameToken = p.advance();
        if (nameToken?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected enum member name", p.tokenAt(nameToken));
        }
        let initializer: Expr | undefined;
        if (p.take("=")) {
            initializer = parseAssignment(p);
        }
        const member: EnumMember = new EnumMember(p.buildIdentifierFromToken(nameToken));
        if (initializer) {
            member.initializer = initializer;
        }
        members.push(p.attachNodeBounds(member, nameToken, p.getLastReadToken() ?? nameToken));

        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
            p.advance();
            continue;
        }
        if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
            continue;
        }
        p.fail("Expected ',' or '}' after enum member", p.tokenAt(separator));
    }

    p.fail("Expected '}' to close enum body", p.tokenAt(openBrace), "block");
}

export function parseDeclareEnumStatement(p: Parser): EnumStatement {
    const declareKeyword = p.advance();
    if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
        p.fail("Expected 'declare' before enum declaration", p.tokenAt(declareKeyword));
    }
    const statement = enumStatement(p, true);
    statement.declared = true;
    return p.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? p.getLastReadToken() ?? declareKeyword);
}

export function namespaceStatement(p: Parser, declared: boolean): NamespaceStatement {
    const declareKeyword = declared ? p.advance() : undefined;
    if (declared && (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare")) {
        p.fail("Expected 'declare' before namespace declaration", p.tokenAt(declareKeyword));
    }

    if (declared && p.is("global")) {
        return parseDeclareGlobalStatement(p, declareKeyword);
    }

    const namespaceKeyword = p.advance();
    if (
        namespaceKeyword?.type !== TokenType.IDENTIFIER ||
        (namespaceKeyword.value !== "namespace" && namespaceKeyword.value !== "module")
    ) {
        p.fail("Expected 'namespace' or 'module' after 'declare'", p.tokenAt(namespaceKeyword));
    }

    const namespaceNameToken = p.advance();
    const isExternalModuleName = declared && namespaceKeyword.value === "module" && namespaceNameToken?.type === TokenType.STRING;
    if (namespaceNameToken?.type !== TokenType.IDENTIFIER && !isExternalModuleName) {
        p.fail("Expected namespace or module name after declaration keyword", p.tokenAt(namespaceNameToken));
    }

    const names: Identifier[] = [];
    let externalModuleName: StringLiteral | undefined;
    if (namespaceNameToken?.type === TokenType.IDENTIFIER) {
        names.push(p.buildIdentifierFromToken(namespaceNameToken));
        while (p.take(".")) {
            const segmentToken = p.advance();
            if (segmentToken?.type !== TokenType.IDENTIFIER) {
                p.fail("Expected identifier after '.' in namespace name", p.tokenAt(segmentToken));
            }
            names.push(p.buildIdentifierFromToken(segmentToken));
        }
    } else if (namespaceNameToken?.type === TokenType.STRING) {
        externalModuleName = p.attachNodeBounds(
            new StringLiteral(namespaceNameToken.value),
            namespaceNameToken,
            namespaceNameToken
        );
    }

    const body = declared ? parseAmbientNamespaceBody(p) : p.block();
    if (declared) {
        markAmbientDeclarations(body.body);
    }

    const statement: NamespaceStatement = new NamespaceStatement(
        namespaceKeyword.value,
        body,
        declared || undefined,
        undefined,
        names.length > 0 ? names : undefined,
        externalModuleName
    );
    const firstToken = declareKeyword ?? namespaceKeyword;
    return p.attachNodeBounds(statement, firstToken, p.getLastReadToken() ?? firstToken);
}

function parseDeclareGlobalStatement(p: Parser, declareKeyword: Token | undefined): NamespaceStatement {
    const globalKeyword = p.advance();
    if (globalKeyword?.type !== TokenType.IDENTIFIER || globalKeyword.value !== "global") {
        p.fail("Expected 'global' after 'declare'", p.tokenAt(globalKeyword));
    }

    const body = parseAmbientNamespaceBody(p);
    markAmbientDeclarations(body.body);

    const statement: NamespaceStatement = new NamespaceStatement("namespace", body, true, true);
    return p.attachNodeBounds(statement, declareKeyword ?? globalKeyword, p.getLastReadToken() ?? globalKeyword);
}

function parseAmbientNamespaceBody(p: Parser): BlockStatement {
    const bodyStartOffset = p.tokens.offset;
    const openBrace = p.advance();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        p.fail("Expected '{' to start namespace body", p.tokenAt(openBrace));
    }

    let depth = 1;
    let closeBrace: Token | undefined;
    while (p.tokens.hasMore) {
        const token = p.advance();
        if (token?.type !== TokenType.SYMBOL) continue;
        if (token.value === "{") depth += 1;
        if (token.value === "}") {
            depth -= 1;
            if (depth === 0) {
                closeBrace = token;
                break;
            }
        }
    }
    if (!closeBrace) {
        p.fail("Expected '}' to close namespace body", p.tokenAt(openBrace), "block");
    }

    // Parse a detached token slice so unsupported declaration-file members can be
    // recovered without moving the surrounding file parser out of the namespace.
    const bodyTokens: Token[] = p.tokens.items.slice(bodyStartOffset, p.tokens.offset);
    const parsed = p.parseDetachedStatement(bodyTokens);
    if (parsed instanceof BlockStatement) {
        return parsed;
    }
    return p.attachNodeBounds(new BlockStatement([]), openBrace, closeBrace);
}

function markAmbientDeclarations(statements: Statement[]): void {
    for (const statement of statements) {
        const declaration = statement instanceof ExportStatement
            ? (statement as ExportStatement).declaration
            : statement;
        if (!declaration) continue;
        if (declaration instanceof VarStatement || declaration instanceof FunctionStatement ||
            declaration instanceof ClassStatement || declaration instanceof InterfaceStatement ||
            declaration instanceof TypeAliasStatement || declaration instanceof EnumStatement ||
            declaration instanceof AnnotationStatement ||
            declaration instanceof NamespaceStatement) {
            (declaration as { declared?: boolean }).declared = true;
        }
    }
}
