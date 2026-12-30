import { type Token, TokenType } from "../lexer/tokenizer";
import {
    ArrayComprehension, ConditionalExpression, type Expr, JsxAttribute, type JsxAttributeLike,
    type JsxChild, JsxElement, JsxExpressionContainer, JsxFragment, JsxSpreadAttribute, JsxText,
    MemberExpression, NullLiteral, StringLiteral, UndefinedLiteral
} from "./ast";
import { parseBraceLambdaExpression } from "./brace";
import { parseAssignment } from "./expression";
import type { Parser } from "./parser";

export function isJsxComponent(tag: string): boolean {
    return /^\p{Lu}/u.test(tag) || tag.includes(".");
}

/**
 * Applies JSX whitespace normalization to raw element text: whitespace runs that
 * span a line break collapse, leading/trailing blank lines are removed, and the
 * surviving lines are joined with single spaces. Text without a line break keeps
 * its inner spacing intact (matching JSX/TSX semantics).
 */
export function normalizeJsxText(raw: string): string {
    const lines = raw.split(/\r\n|\n|\r/);
    const pieces: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i] ?? "";
        if (i !== 0) {
            line = line.replace(/^[ \t]+/, "");
        }
        if (i !== lines.length - 1) {
            line = line.replace(/[ \t]+$/, "");
        }
        if (line.length > 0) {
            pieces.push(line);
        }
    }
    return pieces.join(" ");
}

// --- Embedded XML / JSX ---------------------------------------------------

export function jsx(p: Parser): JsxElement | JsxFragment {
    const open = p.advance(); // '<'

    const next = p.peek();
    if (next?.type === TokenType.SYMBOL && next.value === ">") {
        p.advance(); // '>'
        let children: JsxChild[];
        p.jsxOpenTagNames.push(null);
        try {
            children = jsxChildren(p);
            if (shouldImplicitlyCloseJsxElement(p, null)) {
                p.emitError("JSX fragment is missing closing tag </>", open);
            } else {
                jsxClosingTag(p, null);
            }
        } finally {
            p.jsxOpenTagNames.pop();
        }
        const close = p.getLastReadToken();
        return p.attachNodeBounds(
            new JsxFragment(children),
            open,
            close ?? open
        );
    }

    const parsedName = jsxName(p);
    const tagName = parsedName.text;
    const reference = parsedName.reference;
    const attributes = jsxAttributes(p);

    const afterAttributes = p.advance();
    if (afterAttributes?.type === TokenType.SYMBOL && afterAttributes.value === "/") {
        const gt = p.advance();
        if (!(gt?.type === TokenType.SYMBOL && gt.value === ">")) {
            p.fail("Expected '>' to close self-closing JSX element", p.tokenAt(gt));
        }
        return p.attachNodeBounds(
            new JsxElement(tagName, attributes, [], true, reference),
            open,
            gt
        );
    }
    if (!(afterAttributes?.type === TokenType.SYMBOL && afterAttributes.value === ">")) {
        p.fail("Expected '>' in JSX opening tag", p.tokenAt(afterAttributes));
    }

    let children: JsxChild[];
    p.jsxOpenTagNames.push(tagName);
    try {
        children = jsxChildren(p);
        if (shouldImplicitlyCloseJsxElement(p, tagName)) {
            p.emitError(`JSX element <${tagName}> is missing closing tag </${tagName}>`, open);
        } else {
            jsxClosingTag(p, tagName);
        }
    } finally {
        p.jsxOpenTagNames.pop();
    }
    const close = p.getLastReadToken();
    return p.attachNodeBounds(
        new JsxElement(tagName, attributes, children, false, reference),
        open,
        close ?? open
    );
}

function shouldImplicitlyCloseJsxElement(p: Parser, expectedTagName: string | null): boolean {
    const closeLt = p.peek();
    const slash = p.peek(1);
    if (
        !(closeLt?.type === TokenType.SYMBOL && closeLt.value === "<")
        || !(slash?.type === TokenType.SYMBOL && slash.value === "/")
    ) {
        return false;
    }

    const firstName = p.peek(2);
    let actualTagName: string | null;
    if (firstName?.type === TokenType.SYMBOL && firstName.value === ">") {
        actualTagName = null;
    } else if (firstName?.type === TokenType.IDENTIFIER) {
        actualTagName = firstName.value;
        let offset = 3;
        while (p.peek(offset)?.type === TokenType.SYMBOL && p.peek(offset)?.value === ".") {
            const segment = p.peek(offset + 1);
            if (segment?.type !== TokenType.IDENTIFIER) return false;
            actualTagName += "." + segment.value;
            offset += 2;
        }
    } else {
        return false;
    }

    if (actualTagName === expectedTagName) return false;
    const currentIndex = p.jsxOpenTagNames.length - 1;
    return p.jsxOpenTagNames.slice(0, currentIndex).includes(actualTagName);
}

function jsxClosingTag(p: Parser, expectedTagName: string | null): void {
    const closeLt = p.advance();
    if (!(closeLt?.type === TokenType.SYMBOL && closeLt.value === "<")) {
        p.fail("Expected JSX closing tag", p.tokenAt(closeLt));
    }
    const slash = p.advance();
    if (!(slash?.type === TokenType.SYMBOL && slash.value === "/")) {
        p.fail("Expected '/' in JSX closing tag", p.tokenAt(slash));
    }
    if (expectedTagName !== null) {
        const parsedName = jsxName(p);
        const text = parsedName.text;
        if (text !== expectedTagName) {
            p.fail(`JSX closing tag </${text}> does not match opening tag <${expectedTagName}>`, p.tokenAt(closeLt));
        }
    }
    const gt = p.advance();
    if (!(gt?.type === TokenType.SYMBOL && gt.value === ">")) {
        p.fail("Expected '>' to close JSX closing tag", p.tokenAt(gt));
    }
}

function jsxName(p: Parser): { text: string; reference?: Expr } {
    const first = p.advance();
    if (first?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected JSX tag name", p.tokenAt(first));
    }
    let text = first.value;
    let reference: Expr = p.buildIdentifierFromToken(first);
    while (p.take(".")) {
        const part = p.advance();
        if (part?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected identifier after '.' in JSX tag name", p.tokenAt(part));
        }
        text += "." + part.value;
        const property = p.buildIdentifierFromToken(part);
        reference = p.attachNodeBounds(
            new MemberExpression(reference, property, false),
            first,
            part
        );
    }
    return isJsxComponent(text) ? { text, reference } : { text };
}

function jsxAttributes(p: Parser): JsxAttributeLike[] {
    const attributes: JsxAttributeLike[] = [];
    while (true) {
        const token = p.peek();
        if (token?.type === TokenType.SYMBOL && (token.value === ">" || token.value === "/")) {
            break;
        }
        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            const openBrace = p.advance();
            const dots = p.advance();
            if (!(dots?.type === TokenType.SYMBOL && dots.value === "...")) {
                p.fail("Expected '...' in JSX spread attribute", p.tokenAt(dots));
            }
            const expression = parseAssignment(p);
            const closeBrace = p.advance();
            if (!(closeBrace?.type === TokenType.SYMBOL && closeBrace.value === "}")) {
                p.fail("Expected '}' to close JSX spread attribute", p.tokenAt(closeBrace));
            }
            attributes.push(p.attachNodeBounds(
                new JsxSpreadAttribute(expression),
                openBrace,
                closeBrace
            ));
            continue;
        }
        const nameToken = p.advance();
        if (nameToken?.type !== TokenType.IDENTIFIER) {
            p.fail("Expected JSX attribute name", p.tokenAt(nameToken));
        }
        let value: JsxAttribute["value"];
        let lastToken: Token = nameToken;
        if (p.take("=")) {
            const valueToken = p.peek();
            if (valueToken?.type === TokenType.STRING) {
                p.advance();
                value = p.attachNodeBounds(
                    new StringLiteral(valueToken.value),
                    valueToken,
                    valueToken
                );
                lastToken = valueToken;
            } else if (valueToken?.type === TokenType.SYMBOL && valueToken.value === "{") {
                const container = jsxContainer(p);
                value = container;
                lastToken = container.lastToken ?? valueToken;
            } else {
                p.fail("Expected JSX attribute value", p.tokenAt(valueToken));
            }
        }
        attributes.push(p.attachNodeBounds(
            new JsxAttribute(nameToken.value, value),
            nameToken,
            lastToken
        ));
    }
    return attributes;
}

function jsxContainer(p: Parser): JsxExpressionContainer {
    const open = p.advance(); // '{'
    const emptyClose = p.peek();
    if (emptyClose?.type === TokenType.SYMBOL && emptyClose.value === "}") {
        p.advance();
        const expression = p.attachNodeBounds(new UndefinedLiteral(), emptyClose, emptyClose);
        return p.attachNodeBounds(
            new JsxExpressionContainer(expression),
            open,
            emptyClose
        );
    }
    const checkpoint = p.tokens.offset;
    try {
        const expression = parseAssignment(p);
        const close = p.advance();
        if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
            p.fail("Expected '}' to close JSX expression", p.tokenAt(close));
        }
        return p.attachNodeBounds(
            new JsxExpressionContainer(expression),
            open,
            close
        );
    } catch (error) {
        p.rewind(checkpoint);
        if (p.is("{")) {
            const expression = parseBraceLambdaExpression(p, null);
            const close = p.advance();
            if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
                p.fail("Expected '}' to close JSX expression", p.tokenAt(close));
            }
            return p.attachNodeBounds(
                new JsxExpressionContainer(expression),
                open,
                close
            );
        }
        throw error;
    }
}

function jsxMarker(p: Parser, prefix: "#" | ":" | "/", keyword?: string): boolean {
    const open = p.peek();
    const marker = p.peek(1);
    const name = p.peek(2);
    return open?.type === TokenType.SYMBOL
        && open.value === "{"
        && marker?.type === TokenType.SYMBOL
        && marker.value === prefix
        && name?.type === TokenType.IDENTIFIER
        && (keyword === undefined || name.value === keyword);
}

function consumeJsxBlockMarker(p: Parser, prefix: "#" | ":" | "/", keyword: string): { open: Token; close: Token } {
    const open = p.advance();
    const marker = p.advance();
    const name = p.advance();
    if (!(open?.type === TokenType.SYMBOL && open.value === "{")
        || !(marker?.type === TokenType.SYMBOL && marker.value === prefix)
        || !(name?.type === TokenType.IDENTIFIER && name.value === keyword)) {
        p.fail(`Expected JSX block marker '{${prefix}${keyword}}'`, p.tokenAt(open));
    }
    const close = p.advance();
    if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
        p.fail(`Expected '}' to close JSX block marker`, p.tokenAt(close));
    }
    return { open, close };
}

function jsxChildrenAsExpression(p: Parser, children: JsxChild[], fallback: Token): Expr {
    if (children.length === 1) {
        const child = children[0]!;
        if (child instanceof JsxExpressionContainer) {
            return child.expression;
        }
        if (child instanceof JsxElement || child instanceof JsxFragment) {
            return child;
        }
    }
    return p.attachNodeBounds(
        new JsxFragment(children),
        children[0]?.firstToken ?? fallback,
        children[children.length - 1]?.lastToken ?? fallback
    );
}

function jsxFor(p: Parser): JsxExpressionContainer {
    const open = p.advance();
    p.advance(); // '#'
    p.advance(); // 'for'
    const iteratorToken = p.advance();
    if (iteratorToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected an iterator name after '{#for'", p.tokenAt(iteratorToken));
    }
    const iterationToken = p.advance();
    if (iterationToken?.type !== TokenType.IDENTIFIER || (iterationToken.value !== "of" && iterationToken.value !== "in")) {
        p.fail("Expected 'of' or 'in' in JSX for block", p.tokenAt(iterationToken));
    }
    const iterable = parseAssignment(p);
    const headerClose = p.advance();
    if (!(headerClose?.type === TokenType.SYMBOL && headerClose.value === "}")) {
        p.fail("Expected '}' to close JSX for block header", p.tokenAt(headerClose));
    }

    const body = jsxChildrenAsExpression(p, jsxChildren(p, true), headerClose);
    if (!jsxMarker(p, "/", "for")) {
        p.fail("Expected '{/for}' to close JSX for block", p.tokenAt(p.peek()));
    }
    const closing = consumeJsxBlockMarker(p, "/", "for");
    const loop = p.attachNodeBounds(
        new ArrayComprehension(
            p.buildIdentifierFromToken(iteratorToken),
            iterable,
            body,
            iterationToken.value as "in" | "of"
        ),
        open,
        closing.close
    );
    return p.attachNodeBounds(new JsxExpressionContainer(loop), open, closing.close);
}

function jsxIf(p: Parser): JsxExpressionContainer {
    const open = p.advance();
    p.advance(); // '#'
    p.advance(); // 'if'
    const conditions: Expr[] = [parseAssignment(p)];
    const headerClose = p.advance();
    if (!(headerClose?.type === TokenType.SYMBOL && headerClose.value === "}")) {
        p.fail("Expected '}' to close JSX if block header", p.tokenAt(headerClose));
    }

    const branches: Expr[] = [];
    let fallback: Expr = p.attachNodeBounds(new NullLiteral(), headerClose, headerClose);
    while (true) {
        branches.push(jsxChildrenAsExpression(p, jsxChildren(p, true), headerClose));
        if (!jsxMarker(p, ":", "else")) {
            break;
        }
        p.advance(); // '{'
        p.advance(); // ':'
        p.advance(); // 'else'
        const next = p.peek();
        if (next?.type === TokenType.IDENTIFIER && next.value === "if") {
            p.advance();
            conditions.push(parseAssignment(p));
            const elseIfClose = p.advance();
            if (!(elseIfClose?.type === TokenType.SYMBOL && elseIfClose.value === "}")) {
                p.fail("Expected '}' to close JSX else-if marker", p.tokenAt(elseIfClose));
            }
            continue;
        }
        const elseClose = p.advance();
        if (!(elseClose?.type === TokenType.SYMBOL && elseClose.value === "}")) {
            p.fail("Expected '}' to close JSX else marker", p.tokenAt(elseClose));
        }
        fallback = jsxChildrenAsExpression(p, jsxChildren(p, true), elseClose);
        break;
    }

    if (!jsxMarker(p, "/", "if")) {
        p.fail("Expected '{/if}' to close JSX if block", p.tokenAt(p.peek()));
    }
    const closing = consumeJsxBlockMarker(p, "/", "if");
    let expression = fallback;
    for (let index = conditions.length - 1; index >= 0; index -= 1) {
        expression = p.attachNodeBounds(
            new ConditionalExpression(conditions[index]!, branches[index]!, expression),
            conditions[index]!.firstToken ?? open,
            closing.close
        );
    }
    return p.attachNodeBounds(new JsxExpressionContainer(expression), open, closing.close);
}

function jsxChildren(p: Parser, stopAtBlockBoundary: boolean = false): JsxChild[] {
    const children: JsxChild[] = [];
    while (true) {
        const token = p.peek();
        if (!token || token.type === TokenType.END_OF_FILE) {
            p.fail("Unterminated JSX element", p.tokenAt(token));
        }
        if (token.type === TokenType.JSX_TEXT) {
            p.advance();
            const normalized = normalizeJsxText(token.value);
            if (normalized.length > 0) {
                children.push(p.attachNodeBounds(
                    new JsxText(normalized),
                    token,
                    token
                ));
            }
            continue;
        }
        if (token.type === TokenType.SYMBOL && token.value === "{") {
            if (jsxMarker(p, "#", "for")) {
                children.push(jsxFor(p));
                continue;
            }
            if (jsxMarker(p, "#", "if")) {
                children.push(jsxIf(p));
                continue;
            }
            if (stopAtBlockBoundary && (jsxMarker(p, ":") || jsxMarker(p, "/"))) {
                break;
            }
            const after = p.peek(1);
            if (after?.type === TokenType.SYMBOL && after.value === "}") {
                // Empty/comment-only expression container: `{}` or `{/* ... */}`.
                p.advance();
                p.advance();
                continue;
            }
            children.push(jsxContainer(p));
            continue;
        }
        if (token.type === TokenType.SYMBOL && token.value === "<") {
            const after = p.peek(1);
            if (after?.type === TokenType.SYMBOL && after.value === "/") {
                break;
            }
            children.push(jsx(p));
            continue;
        }
        p.fail("Unexpected token in JSX children", p.tokenAt(token));
    }
    return children;
}
