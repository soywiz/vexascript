import { TokenType } from "../lexer/tokenizer";
import {
    AnnotationApplication, AnnotationStatement, ClassExpression, ClassStatement, ExportStatement, type Expr,
    ExprStatement, FunctionParameter, FunctionStatement, Identifier, IntLiteral, type Program,
    type Statement, StringLiteral
} from "./ast";
import { primaryParameters } from "./class";
import { hasNamedDefaultClassDeclaration } from "./export";
import { parseAssignment, primary, typeArgumentsFollowedBy, tryParseNamedArgument } from "./expression";
import type { Parser } from "./parser";
import { walkAst } from "./traversal";

/**
 * Collects every `@Annotation` application reachable from the program, wherever
 * it appears: on top-level declarations, on class members, and inside
 * exported/namespaced declarations.
 *
 * LSP features (navigation, signature help) consume this single traversal so
 * member and top-level annotations are handled through one path instead of each
 * surface re-deciding where annotations may appear. The shared `walkAst` visits
 * the `annotations` arrays as ordinary child nodes, so any future annotation
 * location is covered automatically.
 */
export function programAnnotationApplications(program: Program): AnnotationApplication[] {
  const applications: AnnotationApplication[] = [];
  walkAst(program, (node) => {
    if (node instanceof AnnotationApplication) {
      applications.push(node);
    }
  });
  return applications;
}

export function annotationApplications(p: Parser): AnnotationApplication[] {
    const annotations: AnnotationApplication[] = [];
    while (p.is("@")) annotations.push(parseAnnotationApplication(p));
    return annotations;
}

export function annotatedStatement(p: Parser, defaultExport = false): Statement {
    const annotations = annotationApplications(p);
    let statement: Statement;
    if (defaultExport && p.peek()?.value === "class" && !hasNamedDefaultClassDeclaration(p)) {
        const expression = p.parseExpressionOrThrow();
        statement = p.attachNodeBounds(new ExprStatement(expression), expression.firstToken, expression.lastToken);
    } else {
        statement = p.parseStatementOrThrow();
    }
    const declaration = statement instanceof ExportStatement ? statement.declaration : statement;
    const target = declaration instanceof ClassStatement && !declaration.declared
        ? declaration : declaration instanceof ExprStatement && declaration.expression instanceof ClassExpression
            ? declaration.expression : statement;
    target.annotations = [...annotations, ...(target.annotations ?? [])];
    for (const annotation of annotations) {
        if (!annotation.path && !annotation.expression) applyBuiltinAnnotation(p, target, annotation);
    }
    return p.attachNodeBounds(statement, annotations[0]?.firstToken, statement.lastToken);
}

function parseAnnotationApplication(p: Parser): AnnotationApplication {
    const atToken = p.advance();
    if (atToken?.type !== TokenType.SYMBOL || atToken.value !== "@") {
        p.fail("Expected '@'", p.tokenAt(atToken));
    }
    if (p.is("(")) {
        const expression = primary(p);
        const location = p.attachNodeBounds(new Identifier(""), atToken, atToken);
        return p.attachNodeBounds(
            new AnnotationApplication(location, [], undefined, undefined, expression),
            atToken, p.getLastReadToken()
        );
    }
    const annotationName = p.advance();
    if (annotationName?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected annotation name after '@'", p.tokenAt(annotationName));
    }
    const path: Identifier[] = [];
    while (p.peek()?.value === ".") {
        p.advance();
        const part = p.advance();
        if (part?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected decorator name after '.'", p.tokenAt(part));
        }
        path.push(p.buildIdentifierFromToken(part));
    }
    const genericArgs = p.peek()?.value === "<" ? typeArgumentsFollowedBy(p, "(") ?? undefined : undefined;
    const openParen = p.peek();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        return p.attachNodeBounds(
            new AnnotationApplication(p.buildIdentifierFromToken(annotationName), [], path.length ? path : undefined),
            atToken,
            path.at(-1)?.lastToken ?? annotationName
        );
    }
    p.advance();
    const args = p.parseDelimitedList<Expr>(")", () => tryParseNamedArgument(p) ?? parseAssignment(p), "annotation argument list");
    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail(`Expected ')' after '@${annotationName.value}' arguments`, p.tokenAt(closeParen));
    }
    return p.attachNodeBounds(
        new AnnotationApplication(p.buildIdentifierFromToken(annotationName), args, path.length ? path : undefined, genericArgs),
        atToken,
        closeParen
    );
}

function applyBuiltinAnnotation(p: Parser, statement: Statement, annotation: AnnotationApplication): void {
    const name = annotation.name.name;
    const ffiLayoutAnnotation = name === "FFIStruct" || name === "FFIAlign";
    if (name !== "JsName" && name !== "JsInline" && name !== "FFILibrary" && !ffiLayoutAnnotation) {
        return;
    }
    if (ffiLayoutAnnotation) {
        const layoutTarget = statement instanceof ExportStatement && statement.declaration
            ? statement.declaration
            : statement;
        if (!(layoutTarget instanceof ClassStatement)) {
            p.fail(`'@${name}' can only be applied to a class declaration`, p.tokenAt(annotation.name.firstToken));
        }
        if (annotation.args.length !== 1 || !(annotation.args[0] instanceof IntLiteral)) {
            p.fail(`Expected a single integer argument in '@${name}'`, p.tokenAt(annotation.args[0]?.firstToken));
        }
        if (layoutTarget !== statement) {
            layoutTarget.annotations = [...(layoutTarget.annotations ?? []), annotation];
        }
        return;
    }
    if (name === "FFILibrary") {
        const libraryTarget = statement instanceof ExportStatement && statement.declaration
            ? statement.declaration
            : statement;
        if (!(libraryTarget instanceof ClassStatement)) {
            p.fail("'@FFILibrary' can only be applied to a class declaration", p.tokenAt(annotation.name.firstToken));
        }
        if (annotation.args.length === 0 || annotation.args.some((candidate) => !(candidate instanceof StringLiteral))) {
            p.fail("Expected one or more string arguments in '@FFILibrary'", p.tokenAt(annotation.args[0]?.firstToken));
        }
        if (libraryTarget !== statement) {
            libraryTarget.annotations = [...(libraryTarget.annotations ?? []), annotation];
        }
        return;
    }
    const argument = annotation.args[0];
    if (annotation.args.length !== 1 || !(argument instanceof StringLiteral)) {
        p.fail(`Expected a single string argument in '@${name}'`, p.tokenAt(argument?.firstToken));
    }
    if (name === "JsInline") {
        if (!(statement instanceof FunctionStatement)) {
            p.fail("'@JsInline' can only be applied to a function declaration", p.tokenAt(annotation.name.firstToken));
        }
        (statement as FunctionStatement).jsInline = (argument as StringLiteral).value;
        return;
    }
    statement.jsName = (argument as StringLiteral).value;
}

export function annotationStatement(p: Parser): AnnotationStatement {
    const annotationKeyword = p.advance();
    if (annotationKeyword?.type !== TokenType.IDENTIFIER || annotationKeyword.value !== "annotation") {
        p.fail("Expected annotation declaration statement", p.tokenAt(annotationKeyword));
    }
    const nameToken = p.advance();
    if (nameToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected annotation name after 'annotation'", p.tokenAt(nameToken));
    }
    const openParen = p.peek();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        const statement: AnnotationStatement = new AnnotationStatement(p.buildIdentifierFromToken(nameToken), []);
        return p.attachNodeBounds(statement, annotationKeyword, nameToken);
    }
    p.advance();
    const parameters = parseAnnotationParameters(p);
    const closeParen = p.advance();
    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
        p.fail("Expected ')' after annotation parameters", p.tokenAt(closeParen));
    }
    const statement: AnnotationStatement = new AnnotationStatement(p.buildIdentifierFromToken(nameToken), parameters);
    p.attachNonEnumerableToken(statement, "parametersCloseParen", closeParen);
    return p.attachNodeBounds(statement, annotationKeyword, closeParen);
}

function parseAnnotationParameters(p: Parser): FunctionParameter[] {
    if (p.is("...")) {
        return p.parameters();
    }
    return primaryParameters(p).map(parameter => {
        const readOnly = parameter.isReadonly || parameter.declarationKind === "val" || parameter.declarationKind === "const";
        const result = new FunctionParameter(parameter.name, parameter.accessModifier ?? "public", readOnly || undefined);
        if (parameter.typeAnnotation) result.typeAnnotation = parameter.typeAnnotation;
        if (parameter.defaultValue) result.defaultValue = parameter.defaultValue;
        return p.attachNodeBounds(result, parameter.firstToken, parameter.lastToken);
    });
}
