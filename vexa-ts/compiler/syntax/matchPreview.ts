import {
    ArrayHole, ArrayLiteral, BinaryExpression, BlockStatement, type Expr, Identifier, IntLiteral,
    MatcherBindingPattern, MemberExpression, ObjectLiteral, ObjectProperty, SpreadExpression,
    type Statement, VarStatement
} from "./ast";

function collectMatcherBindings(pattern: Expr, value: Expr, declarations: VarStatement[]): void {
    if (pattern instanceof MatcherBindingPattern) {
        declarations.push(new VarStatement(
            "val",
            pattern.name,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            pattern.typeAnnotation,
            value
        ));
        return;
    }
    if (pattern instanceof ObjectLiteral) {
        for (const property of pattern.properties) {
            if (!(property instanceof ObjectProperty) || property.shorthand || property.computed) continue;
            const propertyValue = new MemberExpression(value, property.key, !(property.key instanceof Identifier));
            collectMatcherBindings(property.value, propertyValue, declarations);
        }
        return;
    }
    if (!(pattern instanceof ArrayLiteral)) return;
    const wildcardIndex = pattern.elements.findIndex((element) =>
        element instanceof SpreadExpression && element.matcherWildcard === true
    );
    for (let index = 0; index < pattern.elements.length; index += 1) {
        const element = pattern.elements[index]!;
        if (element instanceof ArrayHole || element instanceof SpreadExpression) continue;
        const subjectIndex: Expr = wildcardIndex >= 0 && index > wildcardIndex
            ? new BinaryExpression(
                "-",
                new MemberExpression(value, new Identifier("length"), false),
                new IntLiteral(pattern.elements.length - index)
            )
            : new IntLiteral(index);
        collectMatcherBindings(element, new MemberExpression(value, subjectIndex, true), declarations);
    }
}

export function matchPreviewBindings(pattern: Expr, subject: Expr, body: Statement): Statement {
    const declarations: VarStatement[] = [];
    collectMatcherBindings(pattern, subject, declarations);
    if (declarations.length === 0) return body;
    const statements: Statement[] = [];
    for (const declaration of declarations) statements.push(declaration);
    if (body instanceof BlockStatement) {
        for (const statement of body.body) statements.push(statement);
    } else {
        statements.push(body);
    }
    return new BlockStatement(statements);
}
