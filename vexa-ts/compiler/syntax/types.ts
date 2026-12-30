import { hasLineBreakBetween, typeTokenText } from "../lexer/tokenHelpers";
import { SourcePosition, type Token, TokenType } from "../lexer/tokenizer";
import { Identifier, TypeParameter } from "./ast";
import { type Parser, tokenWithValue } from "./parser";

export function typeAngleDepthAfterSymbol(depth: number, symbol: string): number {
    if (symbol === "<") {
        return depth + 1;
    }
    if ([">", ">>", ">>>"].includes(symbol)) {
        return Math.max(0, depth - symbol.length);
    }
    return depth;
}

function appendCompactTypeToken(text: string, token: Token): string {
    const tokenText = typeTokenText(token);
    const previous = text.at(-1) ?? "";
    const needsSpace = token.type === TokenType.IDENTIFIER && /[A-Za-z0-9_$>\])\u0080-\uffff]/.test(previous);
    return `${text}${needsSpace ? " " : ""}${tokenText}`;
}

export function typeParameters(p: Parser): TypeParameter[] {
    const open = p.peek();
    if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
        return [];
    }
    p.advance();

    const parameters: TypeParameter[] = [];
    while (p.tokens.hasMore) {
        if (consumeGenericCloseAngle(p)) {
            break;
        }
        const firstToken = p.advance();
        let token = firstToken;
        let isConst = false;
        while (
            token?.type === TokenType.IDENTIFIER &&
            ["const", "in", "out"].includes(token.value) &&
            p.peek()?.type === TokenType.IDENTIFIER &&
            p.peek()?.value !== "extends"
        ) {
            isConst = isConst || token.value === "const";
            token = p.advance();
        }
        if (token?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected type parameter name", p.tokenAt(token));
        }
        const parameter: TypeParameter = new TypeParameter(p.buildIdentifierFromToken(token));
        if (isConst) {
            parameter.isConst = true;
        }
        if (p.take("extends")) {
            parameter.constraint = typeAnnotation(p);
        }
        if (p.take("=")) {
            parameter.defaultType = typeAnnotation(p);
        }
        parameters.push(p.attachNodeBounds(
            parameter,
            firstToken ?? token,
            parameter.defaultType?.lastToken ?? parameter.constraint?.lastToken ?? token
        ));

        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
            p.advance();
            if (consumeGenericCloseAngle(p)) {
                break;
            }
            continue;
        }
        if (consumeGenericCloseAngle(p)) {
            break;
        }
        p.fail("Expected ',' or '>' in type parameter list", p.tokenAt(separator));
    }

    return parameters;
}

export function typeAnnotation(p: Parser): Identifier {
    const firstToken = p.peek();
    const typeName = typeText(p);
    const lastToken = p.getLastReadToken() ?? firstToken;
    if (!firstToken || !lastToken) {
        p.fail("Expected type identifier", p.tokenAt(firstToken));
    }
    return p.attachNodeBounds(
        new Identifier(typeName),
        firstToken,
        lastToken
    );
}

export function returnAnnotation(p: Parser): Identifier {
    const annotation = typeAnnotation(p);
    if (
        p.is("?") &&
        p.peek(1)?.type === TokenType.SYMBOL &&
        (p.peek(1)?.value === "{" || p.peek(1)?.value === "=>")
    ) {
        const questionToken = p.advance()!;
        annotation.name += "?";
        p.attachNodeBounds(annotation, annotation.firstToken, questionToken);
    }
    return annotation;
}

export function consumeGenericCloseAngle(p: Parser): boolean {
    const token = p.peek();
    if (token?.type !== TokenType.SYMBOL || ![">", ">>", ">>>"].includes(token.value)) {
        return false;
    }

    if (token.value === ">") {
        p.advance();
        return true;
    }

    const start = new SourcePosition(
        token.range.start.offset + 1,
        token.range.start.line,
        token.range.start.column + 1
    );
    p.typeCloseRemainder = tokenWithValue(token, token.value.slice(1), start);
    return true;
}

function typeText(p: Parser, nullable = true): string {
    const checkType = parseUnionTypeAnnotationText(p, nullable);
    const isKeyword = p.peek();
    if (isKeyword?.type === TokenType.IDENTIFIER && isKeyword.value === "is") {
        p.advance();
        return `${checkType} is ${parseUnionTypeAnnotationText(p, nullable)}`;
    }
    const extendsKeyword = p.peek();
    if (extendsKeyword?.type !== TokenType.IDENTIFIER || extendsKeyword.value !== "extends") {
        return checkType;
    }

    p.advance();
    // The question mark after the constraint belongs to the conditional, even at a line break.
    const constraintType = parseUnionTypeAnnotationText(p, false);
    const question = p.advance();
    if (question?.type !== TokenType.SYMBOL || question.value !== "?") {
        p.fail("Expected '?' in conditional type annotation", p.tokenAt(question));
    }
    const trueType = typeText(p);
    const colon = p.advance();
    if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
        p.fail("Expected ':' in conditional type annotation", p.tokenAt(colon));
    }
    const falseType = typeText(p, nullable);
    return `${checkType} extends ${constraintType} ? ${trueType} : ${falseType}`;
}

export function parseUnionTypeAnnotationText(p: Parser, nullable = true): string {
    // A multiline union may start with a separator.
    while (p.is("|")) p.advance();
    let typeName = parseIntersectionTypeAnnotationText(p, nullable);
    while (p.take("|")) {
        typeName += ` | ${parseIntersectionTypeAnnotationText(p, nullable)}`;
    }
    return typeName;
}

function parseIntersectionTypeAnnotationText(p: Parser, nullable: boolean): string {
    let typeName = parsePrimaryTypeAnnotationText(p, nullable);
    while (p.take("&")) {
        typeName += ` & ${parsePrimaryTypeAnnotationText(p, nullable)}`;
    }
    return typeName;
}

function parsePrimaryTypeAnnotationText(p: Parser, nullable: boolean): string {
    const start = p.peek();

    const templateLiteralType = templateType(p);
    if (templateLiteralType) {
        return `${templateLiteralType}${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    if (start?.type === TokenType.SYMBOL && start.value === "<") {
        const generics = readAngleBracketTypeText(p);
        const openParen = p.advance();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            p.fail("Expected '(' after generic function type parameters", p.tokenAt(openParen));
        }
        const parameterText = readParenthesizedTypeText(p, openParen);
        const arrow = p.advance();
        if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "=>" && arrow.value !== "->")) {
            p.fail("Expected '=>' or '->' in function type annotation", p.tokenAt(arrow));
        }
        const returnType = typeText(p, nullable);
        return `<${generics}>(${parameterText}) => ${returnType}`;
    }

    if (start?.type === TokenType.SYMBOL && start.value === "(") {
        const openParen = p.advance()!;
        if (isFunctionTypeAnnotationStart(p)) {
            const parameterText = readParenthesizedTypeText(p, openParen);
            const arrow = p.advance();
            if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "=>" && arrow.value !== "->")) {
                p.fail("Expected '=>' or '->' in function type annotation", p.tokenAt(arrow));
            }
            const returnType = typeText(p, nullable);
            return `(${parameterText}) => ${returnType}`;
        }

        const innerType = typeText(p);
        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' to close type annotation", p.tokenAt(closeParen));
        }
        return `(${innerType})${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    if (start?.type === TokenType.SYMBOL && start.value === "[") {
        p.advance();
        const elements: string[] = [];
        while (p.tokens.hasMore) {
            if (p.take("]")) {
                break;
            }
            let elementPrefix = "";
            if (p.take("...")) {
                elementPrefix = "...";
            }
            let elementType = `${elementPrefix}${typeText(p)}`;
            const optionalLabel = p.peek();
            if (optionalLabel?.type === TokenType.SYMBOL && optionalLabel.value === "?") {
                const afterQuestion = p.tokens.items[p.tokens.offset + 1];
                if (afterQuestion?.type === TokenType.SYMBOL && afterQuestion.value === ":") {
                    p.advance();
                    p.advance();
                    elementType += `?: ${typeText(p)}`;
                } else if (
                    afterQuestion?.type === TokenType.SYMBOL &&
                    (afterQuestion.value === "," || afterQuestion.value === "]")
                ) {
                    p.advance();
                    elementType += "?";
                }
            } else if (optionalLabel?.type === TokenType.SYMBOL && optionalLabel.value === ":") {
                p.advance();
                elementType += `: ${typeText(p)}`;
            }
            elements.push(elementType);
            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                p.advance();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === "]") {
                p.advance();
                break;
            }
            p.fail("Expected ',' or ']' in tuple type annotation", p.tokenAt(separator));
        }
        return `[${elements.join(", ")}]${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    if (start?.type === TokenType.SYMBOL && start.value === "{") {
        p.advance();
        const properties: string[] = [];
        while (p.tokens.hasMore) {
            if (p.take("}")) {
                break;
            }

            if (isMappedTypeMemberStart(p)) {
                properties.push(parseMappedTypeMemberText(p));
                const separator = p.peek();
                if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                    p.advance();
                    continue;
                }
                if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                    p.advance();
                    break;
                }
                p.fail("Expected ',', ';', or '}' after mapped type member", p.tokenAt(separator));
            }

            if (isOpaqueTypeLiteralMemberStart(p)) {
                properties.push(parseOpaqueTypeLiteralMemberText(p));
                const separator = p.peek();
                if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                    p.advance();
                    continue;
                }
                if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                    p.advance();
                    break;
                }
                p.fail("Expected ',', ';', or '}' in type literal", p.tokenAt(separator));
            }

            let readonlyText = "";
            if (
                p.is("readonly") &&
                p.peek(1) &&
                [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(p.peek(1)!.type)
            ) {
                readonlyText = `${p.advance()!.value} `;
            }

            const member = p.peek();
            const anonymous = member?.type === TokenType.SYMBOL && (member.value === "(" || member.value === "<");
            if (anonymous || isTypeLiteralMethodSignatureStart(p)) {
                properties.push(`${readonlyText}${parseTypeLiteralMethodSignatureText(p, anonymous)}`);
                const separator = p.peek();
                if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                    p.advance();
                    continue;
                }
                if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                    p.advance();
                    break;
                }
                if (hasLineBreakBetween(p.getLastReadToken(), separator)) continue;
                p.fail("Expected ',', ';', or '}' in type literal", p.tokenAt(separator));
            }

            const propertyName = p.advance();
            if (!propertyName || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(propertyName.type)) {
                p.fail("Expected property name in type literal", p.tokenAt(propertyName));
            }

            let nameText = `${readonlyText}${typeTokenText(propertyName)}`;
            if (p.take("?")) {
                nameText += "?";
            }

            const colon = p.advance();
            if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                p.fail("Expected ':' after type literal property name", p.tokenAt(colon));
            }

            properties.push(`${nameText}: ${typeText(p)}`);
            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                p.advance();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                p.advance();
                break;
            }
            if (hasLineBreakBetween(p.getLastReadToken(), separator)) continue;
            p.fail("Expected ',', ';', or '}' in type literal", p.tokenAt(separator));
        }
        return `{ ${properties.join(", ")} }${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    if (start?.type === TokenType.IDENTIFIER && start.value === "infer") {
        p.advance();
        let inferredType = `infer ${parsePrimaryTypeAnnotationText(p, nullable)}`;
        if (p.take("extends")) {
            inferredType += ` extends ${parseUnionTypeAnnotationText(p, nullable)}`;
        }
        return inferredType;
    }

    if (start?.type === TokenType.IDENTIFIER && (start.value === "keyof" || start.value === "typeof")) {
        p.advance();
        const operand = start.value === "typeof"
            ? typeQueryOperand(p)
            : parsePrimaryTypeAnnotationText(p, nullable);
        return `${start.value} ${operand}${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    if (start?.type === TokenType.IDENTIFIER && start.value === "import") {
        p.advance();
        const openParen = p.advance();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            p.fail("Expected '(' after 'import' in type annotation", p.tokenAt(openParen));
        }
        const importPath = p.advance();
        if (importPath?.type !== TokenType.STRING) {
            p.fail("Expected string literal inside import() type annotation", p.tokenAt(importPath));
        }
        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after import() type annotation", p.tokenAt(closeParen));
        }
        let typeName = `import("${importPath.value}")`;
        while (p.is(".") && p.peek(1)?.type === TokenType.IDENTIFIER) {
            p.advance();
            typeName += `.${p.advance()!.value}`;
        }
        if (hasTypeSuffix(p, "<")) {
            const argumentsText = typeArguments(p);
            typeName += `<${argumentsText.join(", ")}>`;
        }
        typeName += parseTypeAnnotationSuffixText(p, nullable);
        return typeName;
    }

    if (start?.type === TokenType.IDENTIFIER && start.value === "unique") {
        p.advance();
        return `unique ${parsePrimaryTypeAnnotationText(p, nullable)}`;
    }

    if (start?.type === TokenType.IDENTIFIER && start.value === "readonly") {
        p.advance();
        return `readonly ${parsePrimaryTypeAnnotationText(p, nullable)}`;
    }

    if (start?.type === TokenType.IDENTIFIER && start.value === "asserts") {
        p.advance();
        const assertedTarget = parsePrimaryTypeAnnotationText(p, nullable);
        if (p.take("is")) {
            return `asserts ${assertedTarget} is ${typeText(p)}`;
        }
        return `asserts ${assertedTarget}`;
    }

    if (start?.type === TokenType.IDENTIFIER && (start.value === "abstract" || start.value === "new")) {
        let prefix = "";
        if (start.value === "abstract") {
            p.advance();
            prefix = "abstract ";
            const newToken = p.advance();
            if (newToken?.type !== TokenType.IDENTIFIER || newToken.value !== "new") {
                p.fail("Expected 'new' after 'abstract' in construct signature", p.tokenAt(newToken));
            }
        } else {
            p.advance();
        }
        let generics = "";
        if (p.is("<")) {
            generics = `<${readAngleBracketTypeText(p)}>`;
        }
        const openParen = p.advance();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            p.fail("Expected '(' after construct signature", p.tokenAt(openParen));
        }
        const parameterText = readParenthesizedTypeText(p, openParen);
        const arrow = p.advance();
        if (arrow?.type !== TokenType.SYMBOL || arrow.value !== "=>") {
            p.fail("Expected '=>' in construct signature", p.tokenAt(arrow));
        }
        const returnType = typeText(p, nullable);
        return `${prefix}new${generics} (${parameterText}) => ${returnType}`;
    }

    if (start?.type === TokenType.SYMBOL && start.value === "-") {
        p.advance();
        const literalToken = p.advance();
        if (!literalToken || literalToken.type !== TokenType.NUMBER) {
            p.fail("Expected numeric literal after '-'", p.tokenAt(literalToken));
        }
        return `-${literalToken.value}${parseTypeAnnotationSuffixText(p, nullable)}`;
    }

    const token = p.advance();
    if (!token || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(token.type)) {
        p.fail("Expected type identifier", p.tokenAt(token));
    }

    let typeName = typeTokenText(token);
    while (
        token.type === TokenType.IDENTIFIER &&
        p.is(".") &&
        p.peek(1)?.type === TokenType.IDENTIFIER
    ) {
        p.advance();
        typeName += `.${p.advance()!.value}`;
    }
    if (token.type === TokenType.IDENTIFIER && hasTypeSuffix(p, "<")) {
        const argumentsText = typeArguments(p);
        typeName += `<${argumentsText.join(", ")}>`;
    }

    if (
        token.type === TokenType.IDENTIFIER &&
        p.is(".") &&
        p.is("(", 1)
    ) {
        p.advance();
        const openParen = p.advance()!;
        const parameterText = readParenthesizedTypeText(p, openParen);
        const arrow = p.advance();
        if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "->" && arrow.value !== "=>")) {
            p.fail("Expected '->' in receiver function type annotation", p.tokenAt(arrow));
        }
        const returnType = typeText(p, nullable);
        return `${typeName}.(${parameterText}) => ${returnType}`;
    }

    typeName += parseTypeAnnotationSuffixText(p, nullable);
    return typeName;
}

function templateType(p: Parser): string | null {
    const checkpoint = p.tokens.offset;
    const first = p.peek();
    if (first?.type !== TokenType.STRING) {
        p.rewind(checkpoint);
        return null;
    }

    const firstPlus = p.peek(1);
    const firstInterpolationStart = p.peek(2);
    if (firstPlus?.type !== TokenType.SYMBOL || firstPlus.value !== "+" || !firstInterpolationStart) {
        p.rewind(checkpoint);
        return null;
    }

    let text = `\`${first.value}`;
    p.advance();
    let sawTemplateSegment = false;

    while (p.tokens.hasMore) {
        const plus = p.peek();
        if (plus?.type !== TokenType.SYMBOL || plus.value !== "+") {
            break;
        }
        p.advance();

        const next = p.peek();
        if (next?.type === TokenType.SYMBOL && next.value === "(") {
            p.advance();
            text += "${";
            text += typeText(p);
            const closeParen = p.advance();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                p.rewind(checkpoint);
                return null;
            }
            text += "}";
            sawTemplateSegment = true;
            continue;
        }

        if (next?.type === TokenType.STRING) {
            text += next.value;
            p.advance();
            sawTemplateSegment = true;
            continue;
        }

        p.rewind(checkpoint);
        return null;
    }

    if (!sawTemplateSegment) {
        p.rewind(checkpoint);
        return null;
    }

    text += "`";
    return text;
}

function isMappedTypeMemberStart(p: Parser): boolean {
    const first = p.peek(0);
    if (first?.type === TokenType.SYMBOL && first.value === "[") {
        const second = p.peek(1);
        const third = p.peek(2);
        return second?.type === TokenType.IDENTIFIER && third?.type === TokenType.IDENTIFIER && third.value === "in";
    }
    if (first?.type === TokenType.IDENTIFIER && first.value === "readonly") {
        return p.is("[", 1);
    }
    return (
        first?.type === TokenType.SYMBOL &&
        (first.value === "+" || first.value === "-") &&
        p.is("readonly", 1) &&
        p.is("[", 2)
    );
}

function parseMappedTypeMemberText(p: Parser): string {
    let readonlyModifier = "";
    const first = p.peek();
    if (first?.type === TokenType.SYMBOL && (first.value === "+" || first.value === "-")) {
        readonlyModifier = p.advance()!.value;
    }
    if (p.take("readonly")) {
        readonlyModifier += "readonly ";
    }

    const openBracket = p.advance();
    const parameter = p.advance();
    if (parameter?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected type parameter name in mapped type", p.tokenAt(parameter ?? openBracket));
    }
    const inKeyword = p.advance();
    if (inKeyword?.type !== TokenType.IDENTIFIER || inKeyword.value !== "in") {
        p.fail("Expected 'in' in mapped type", p.tokenAt(inKeyword));
    }
    const keyType = typeText(p);
    let remappedKey = "";
    if (p.take("as")) {
        remappedKey = ` as ${typeText(p)}`;
    }
    const closeBracket = p.advance();
    if (closeBracket?.type !== TokenType.SYMBOL || closeBracket.value !== "]") {
        p.fail("Expected ']' after mapped type key", p.tokenAt(closeBracket));
    }
    let optionalModifier = "";
    if (p.peek()?.type === TokenType.SYMBOL && (p.peek()?.value === "+" || p.peek()?.value === "-")) {
        optionalModifier = p.advance()!.value;
    }
    if (p.take("?")) {
        optionalModifier += "?";
    } else if (optionalModifier !== "") {
        p.fail("Expected '?' after mapped type optional modifier", p.tokenAt(p.peek()));
    }
    const colon = p.advance();
    if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
        p.fail("Expected ':' after mapped type key", p.tokenAt(colon));
    }
    const valueType = typeText(p);
    return `${readonlyModifier}[${parameter.value} in ${keyType}${remappedKey}]${optionalModifier}: ${valueType}`;
}

// On the next line, <T>(...) and [key: string] can start new interface members.
function hasTypeSuffix(p: Parser, symbol: "<" | "["): boolean {
    const token = p.peek();
    return token?.type === TokenType.SYMBOL && token.value === symbol && !hasLineBreakBetween(p.getLastReadToken(), token);
}

export function parseTypeAnnotationSuffixText(p: Parser, nullable = true): string {
    let suffix = "";
    while (hasTypeSuffix(p, "[")) {
        p.advance();
        if (p.take("]")) {
            suffix += "[]";
            continue;
        }

        const indexType = typeText(p);
        const close = p.advance();
        if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
            p.fail("Expected ']' to close indexed access type", p.tokenAt(close));
        }
        suffix += `[${indexType}]`;
    }
    if (nullable && p.is("?")) {
        const questionToken = p.peek()!;
        const nextToken = p.peek(1);
        const previousToken = p.getLastReadToken();
        const optionalBeforeArray =
            nextToken?.type === TokenType.SYMBOL &&
            nextToken.value === "[" &&
            previousToken?.range.end.offset === questionToken.range.start.offset;
        const canEndOptionalType =
            !nextToken ||
            nextToken.type === TokenType.END_OF_FILE ||
            (p.language === "vexa" && hasLineBreakBetween(questionToken, nextToken)) ||
            optionalBeforeArray ||
            (nextToken.type === TokenType.SYMBOL && ["|", "&", ")", "]", "}", ",", ";", "=", ">", ">>", ">>>"].includes(nextToken.value));
        if (canEndOptionalType) {
            p.advance();
            suffix += "?";
            if (optionalBeforeArray) {
                suffix += parseTypeAnnotationSuffixText(p, nullable);
            }
        }
    }
    return suffix;
}

function typeQueryOperand(p: Parser): string {
    const first = p.advance();
    if (!first) {
        p.fail("Expected identifier after 'typeof' in type annotation", p.tokenAt(first));
    }

    let operand = "";
    if (first.type === TokenType.IDENTIFIER && first.value !== "import") {
        operand = first.value;
    } else if (first.type === TokenType.IDENTIFIER && first.value === "import") {
        operand = "import";
        const openParen = p.advance();
        if (!openParen || openParen.type !== TokenType.SYMBOL || openParen.value !== "(") {
            p.fail("Expected '(' after 'import' in type query", p.tokenAt(openParen));
        }
        operand += "(";
        const moduleName = p.advance();
        if (!moduleName || moduleName.type !== TokenType.STRING) {
            p.fail("Expected module string in 'import(...)' type query", p.tokenAt(moduleName));
        }
        operand += JSON.stringify(moduleName.value);
        const closeParen = p.advance();
        if (!closeParen || closeParen.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after module string in 'import(...)' type query", p.tokenAt(closeParen));
        }
        operand += ")";
    } else {
        p.fail("Expected identifier after 'typeof' in type annotation", p.tokenAt(first));
    }

    while (p.take(".")) {
        const property = p.advance();
        if (!property || property.type !== TokenType.IDENTIFIER) {
            p.fail("Expected property name in 'typeof' type query", p.tokenAt(property));
        }
        operand += `.${property.value}`;
    }
    return operand;
}

function isFunctionTypeAnnotationStart(p: Parser): boolean {
    let depth = 1;
    for (let offset = 0; p.peek(offset); offset += 1) {
        const token = p.peek(offset);
        if (!token) {
            return false;
        }
        if (token.type === TokenType.SYMBOL && token.value === "(") {
            depth += 1;
        } else if (token.type === TokenType.SYMBOL && token.value === ")") {
            depth -= 1;
            if (depth === 0) {
                return p.peek(offset + 1)?.type === TokenType.SYMBOL &&
                    (p.peek(offset + 1)?.value === "=>" || p.peek(offset + 1)?.value === "->");
            }
        }
    }
    return false;
}

function readParenthesizedTypeText(p: Parser, openParen: Token): string {
    let text = "";
    let depth = 1;
    while (p.tokens.hasMore && depth > 0) {
        const token = p.advance();
        if (!token) {
            break;
        }
        if (token.type === TokenType.SYMBOL && token.value === "(") {
            depth += 1;
        } else if (token.type === TokenType.SYMBOL && token.value === ")") {
            depth -= 1;
            if (depth === 0) {
                break;
            }
        }
        text = appendCompactTypeToken(text, token);
    }
    if (depth !== 0) {
        p.fail("Expected ')' to close function type annotation", p.tokenAt(openParen));
    }
    return text;
}

function readAngleBracketTypeText(p: Parser): string {
    const open = p.advance();
    if (open?.type !== TokenType.SYMBOL || open.value !== "<") {
        p.fail("Expected '<' to start generic type text", p.tokenAt(open));
    }
    let text = "";
    let depth = 1;
    while (p.tokens.hasMore && depth > 0) {
        if (consumeGenericCloseAngle(p)) {
            depth -= 1;
            if (depth > 0) text += ">";
        } else {
            const token = p.advance()!;
            if (token.type === TokenType.SYMBOL && token.value === "<") depth += 1;
            text = appendCompactTypeToken(text, token);
        }
    }
    if (depth !== 0) {
        p.fail("Expected '>' to close generic type text", p.tokenAt(open));
    }
    return text;
}

function isOpaqueTypeLiteralMemberStart(p: Parser): boolean {
    const token = p.peek();
    const next = p.peek(1);
    if (!token) {
        return false;
    }
    if (token.type === TokenType.SYMBOL && token.value === "[") {
        return true;
    }
    if (token.type === TokenType.IDENTIFIER && token.value === "readonly" && next?.type === TokenType.SYMBOL && next.value === "[") {
        return true;
    }
    return false;
}

function isTypeLiteralMethodSignatureStart(p: Parser): boolean {
    let offset = 0;
    const name = p.peek(offset);
    if (!name || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(name.type)) {
        return false;
    }
    offset += 1;
    if (p.peek(offset)?.type === TokenType.SYMBOL && p.peek(offset)?.value === "?") {
        offset += 1;
    }
    if (p.peek(offset)?.type === TokenType.SYMBOL && p.peek(offset)?.value === "<") {
        return true;
    }
    return p.peek(offset)?.type === TokenType.SYMBOL && p.peek(offset)?.value === "(";
}

function parseTypeLiteralMethodSignatureText(p: Parser, anonymous: boolean): string {
    let text = "";
    if (!anonymous) {
        const nameToken = p.advance();
        if (!nameToken || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(nameToken.type)) {
            p.fail("Expected method name in type literal", p.tokenAt(nameToken));
        }
        text = typeTokenText(nameToken);
        if (p.take("?")) {
            text += "?";
        }
    }
    if (p.is("<")) {
        text += `<${readAngleBracketTypeText(p)}>`;
    }
    const openParen = p.advance();
    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
        p.fail("Expected '(' after type literal method name", p.tokenAt(openParen));
    }
    text += `(${readParenthesizedTypeText(p, openParen)})`;
    if (p.take(":")) {
        text += `: ${typeText(p)}`;
    }
    return text;
}

function parseOpaqueTypeLiteralMemberText(p: Parser): string {
    let text = "";
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let angleDepth = 0;
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (!token) {
            break;
        }
        if (token.type === TokenType.SYMBOL) {
            if (token.value === "(") parenDepth += 1;
            else if (token.value === ")") parenDepth -= 1;
            else if (token.value === "[") bracketDepth += 1;
            else if (token.value === "]") bracketDepth -= 1;
            else if (token.value === "{") braceDepth += 1;
            else if (token.value === "}") {
                if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
                    break;
                }
                braceDepth -= 1;
            } else if (
                token.value === "<" ||
                token.value === ">" ||
                token.value === ">>" ||
                token.value === ">>>"
            ) {
                angleDepth = typeAngleDepthAfterSymbol(angleDepth, token.value);
            }
            else if ((token.value === ";" || token.value === ",") && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
                break;
            }
        }
        text += typeTokenText(p.advance()!);
    }
    return text.trim();
}

function typeArguments(p: Parser): string[] {
    const open = p.advance();
    if (open?.type !== TokenType.SYMBOL || open.value !== "<") {
        p.fail("Expected '<' to start type argument list", p.tokenAt(open));
    }

    const args: string[] = [];
    while (p.tokens.hasMore) {
        args.push(typeText(p));
        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
            p.advance();
            continue;
        }
        if (consumeGenericCloseAngle(p)) {
            break;
        }
        p.fail("Expected ',' or '>' in type argument list", p.tokenAt(separator));
    }
    return args;
}
