import { TokenType } from "../lexer/tokenizer";
import { type Identifier, ImportSpecifier, ImportStatement, StringLiteral } from "./ast";
import { overloadedName } from "./operator";
import type { Parser } from "./parser";

export function startsImportExpression(p: Parser): boolean {
    return p.is("(", 1) || p.is(".", 1);
}

export function importStatement(p: Parser): ImportStatement {
    const start = p.advance();
    const sideEffectOnly = p.peek()?.type === TokenType.STRING;
    let typeOnly = false;
    let defaultImport: Identifier | undefined;
    let namespaceImport: Identifier | undefined;
    const specifiers: ImportSpecifier[] = [];
    if (!sideEffectOnly) {
        typeOnly = !p.is("from", 1) && !p.is(",", 1) && p.take("type");
        if (typeOnly && p.peek()?.type === TokenType.STRING) {
            p.fail("Expected imported bindings after 'import type'", p.tokenAt());
        }
        if (p.peek()?.type === TokenType.IDENTIFIER) {
            defaultImport = p.buildIdentifierFromToken(p.advance()!);
        }
        if (!defaultImport || p.take(",")) {
            namespaceImport = importClause(p, specifiers);
        }
        p.expect("from", "Expected 'from' after import bindings");
    }
    const from = moduleSpecifier(p, "import");
    const statement = new ImportStatement(specifiers, from, defaultImport, namespaceImport, typeOnly || undefined, sideEffectOnly || undefined);
    return p.attachNodeBounds(statement, start, from.lastToken);
}

export function moduleSpecifier(p: Parser, kind: "import" | "export"): StringLiteral {
    const token = p.advance();
    if (token?.type !== TokenType.STRING) {
        p.fail(`Expected string literal module path in ${kind} statement`, p.tokenAt(token));
    }
    return p.attachNodeBounds(new StringLiteral(token.value), token, token);
}

// Both binding lists allow a value named "type". In "type as A", "as"
// introduces a rename. In "type as" and "type as as A" it is the type name.
export function takeTypeModifier(p: Parser): boolean {
    if (!p.is("type") || p.peek(1)?.type !== TokenType.IDENTIFIER) return false;
    if (p.is("as", 1) && p.peek(2)?.type === TokenType.IDENTIFIER &&
        !(p.is("as", 2) && p.peek(3)?.type === TokenType.IDENTIFIER)) return false;
    p.advance();
    return true;
}

function importClause(p: Parser, specifiers: ImportSpecifier[]): Identifier | undefined {
    if (p.take("*")) {
        p.expect("as", "Expected 'as' after '*' in namespace import");
        return p.identifier("Expected namespace import name");
    }
    p.expect("{", "Expected import bindings or module string after 'import'");
    while (!p.take("}")) {
        const start = p.peek();
        const typeOnly = takeTypeModifier(p);
        const token = p.advance();
        if (token?.type !== TokenType.IDENTIFIER) p.fail("Expected imported symbol name", p.tokenAt(token));
        const imported = p.buildIdentifierFromToken(overloadedName(p, token).name);
        const local = p.take("as") ? p.identifier("Expected local import name after 'as'") : undefined;
        specifiers.push(p.attachNodeBounds(new ImportSpecifier(imported, local, typeOnly || undefined), start, local?.lastToken ?? imported.lastToken));
        if (!p.take(",")) {
            p.expect("}", "Expected ',' or '}' in import specifier list");
            break;
        }
    }
    if (!specifiers.length) p.fail("Expected at least one imported symbol", p.tokenAt());
    return undefined;
}
