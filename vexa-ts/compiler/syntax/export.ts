import { TokenType } from "../lexer/tokenizer";
import { annotatedStatement } from "./annotations";
import { ExportSpecifier, ExportStatement, ExprStatement, NodeKind, type Statement } from "./ast";
import { moduleSpecifier, takeTypeModifier } from "./import";
import type { Parser } from "./parser";

function hasNamedDefaultFunctionDeclaration(p: Parser): boolean {
    let offset = p.startsModifiedFunction() ? 1 : 0;
    if (!p.is("function", offset)) return false;
    offset += p.is("*", offset + 1) ? 2 : 1;
    return p.peek(offset)?.type === TokenType.IDENTIFIER;
}

export function hasNamedDefaultClassDeclaration(p: Parser): boolean {
    const offset = p.is("abstract") ? 2 : 1;
    return p.startsClass() && p.peek(offset)?.type === TokenType.IDENTIFIER &&
        !p.is("extends", offset) && !p.is("implements", offset);
}

function defaultExportDeclaration(p: Parser): Statement {
    if (p.is("@")) return annotatedStatement(p, true);
    if (hasNamedDefaultFunctionDeclaration(p) || hasNamedDefaultClassDeclaration(p)) {
        return p.parseStatementOrThrow();
    }
    const expression = p.parseExpressionOrThrow();
    return p.attachNodeBounds(new ExprStatement(expression), expression.firstToken, expression.lastToken);
}

export function exportStatement(p: Parser): ExportStatement {
    const start = p.advance();
    const statement = new ExportStatement();
    if ((p.is("{", 1) || p.is("*", 1)) && p.take("type")) statement.typeOnly = true;
    if (p.take("*")) {
        statement.exportAll = true;
        if (!statement.typeOnly && p.take("as")) {
            statement.namespaceExport = p.identifier("Expected namespace export name after 'export * as'");
        }
        p.expect("from", "Expected 'from' after export '*'");
        statement.from = moduleSpecifier(p, "export");
    } else if (p.take("{")) {
        statement.specifiers = exportBindings(p);
        if (p.take("from")) statement.from = moduleSpecifier(p, "export");
    } else if (p.take("as")) {
        p.expect("namespace", "Expected 'namespace' after 'export as'");
        statement.namespaceExport = p.identifier("Expected namespace name after 'export as namespace'");
    } else if (p.take("default")) {
        statement.isDefault = true;
        statement.declaration = defaultExportDeclaration(p);
    } else {
        const first = p.peek();
        const declaration = p.parseStatementOrThrow();
        switch (declaration.kind) {
            case NodeKind.VarStatement:
            case NodeKind.FunctionStatement:
            case NodeKind.ClassStatement:
            case NodeKind.NamespaceStatement:
            case NodeKind.EnumStatement:
            case NodeKind.TypeAliasStatement:
            case NodeKind.InterfaceStatement:
            case NodeKind.AnnotationStatement:
                statement.declaration = declaration;
                break;
            default:
                p.fail("Expected declaration or export list after 'export'", p.tokenAt(first));
        }
    }
    return p.attachNodeBounds(statement, start, statement.declaration?.lastToken ?? p.getLastReadToken());
}

function exportBindings(p: Parser): ExportSpecifier[] {
    const bindings: ExportSpecifier[] = [];
    while (!p.take("}")) {
        const start = p.peek();
        const typeOnly = takeTypeModifier(p);
        const name = p.identifier("Expected exported symbol name");
        const alias = p.take("as") ? p.identifier("Expected exported name after 'as'") : undefined;
        const specifier = new ExportSpecifier(alias ?? name, alias ? name : undefined, typeOnly || undefined);
        bindings.push(p.attachNodeBounds(specifier, start, (alias ?? name).lastToken));
        if (!p.take(",")) {
            p.expect("}", "Expected ',' or '}' in export specifier list");
            break;
        }
    }
    return bindings;
}

export function parseTypeScriptExportAssignmentStatement(p: Parser): ExprStatement {
    const exportKeyword = p.advance();
    if (exportKeyword?.type !== TokenType.IDENTIFIER || exportKeyword.value !== "export") {
        p.fail("Expected 'export' in export assignment", p.tokenAt(exportKeyword));
    }

    const equalsToken = p.advance();
    if (equalsToken?.type !== TokenType.SYMBOL || equalsToken.value !== "=") {
        p.fail("Expected '=' after 'export'", p.tokenAt(equalsToken));
    }

    const expression = p.parseExpressionOrThrow();
    p.take(";");

    return p.attachNodeBounds(
        new ExprStatement(expression),
        exportKeyword,
        p.getLastReadToken() ?? exportKeyword
    );
}
