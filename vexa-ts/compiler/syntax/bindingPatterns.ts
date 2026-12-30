import { TokenType } from "../lexer/tokenizer";
import {
    ArrayBindingPattern, BindingElement, BindingHole, type BindingName, type Expr, FloatLiteral, Identifier,
    IntLiteral, type Node, ObjectBindingPattern, StringLiteral
} from "./ast";
import { parseAssignment } from "./expression";
import { objectKey } from "./object";
import type { Parser } from "./parser";
import { typeAnnotation } from "./types";

export function bindingIdentifiers(binding: BindingName): Identifier[] {
  if (binding instanceof Identifier) {
    return [binding];
  }
  const identifiers: Identifier[] = [];
  for (const rawElement of binding.elements) {
    if ((rawElement as Node) instanceof BindingHole) continue;
    const element = rawElement as BindingElement;
    for (const identifier of bindingIdentifiers(element.name)) identifiers.push(identifier);
  }
  return identifiers;
}

export function bindingElements(binding: BindingName): BindingElement[] {
  if (binding instanceof Identifier) {
    return [];
  }
  const elements: BindingElement[] = [];
  for (const rawElement of binding.elements) {
    if ((rawElement as Node) instanceof BindingHole) continue;
    const element = rawElement as BindingElement;
    elements.push(element);
    for (const nested of bindingElements(element.name)) elements.push(nested);
  }
  return elements;
}

export function bindingElementPropertyName(element: BindingElement): string | undefined {
  if (element.propertyName instanceof StringLiteral || element.propertyName instanceof IntLiteral || element.propertyName instanceof FloatLiteral) {
    return String(element.propertyName.value);
  }
  if (element.computed) return undefined;
  if (element.propertyName instanceof Identifier) return element.propertyName.name;
  if (element.name instanceof Identifier) {
    return element.name.name;
  }
  return undefined;
}

export function bindingNameText(binding: BindingName): string {
  if (binding instanceof Identifier) return binding.name;
  const names = bindingIdentifiers(binding).map((identifier) => identifier.name).join(", ");
  return binding instanceof ObjectBindingPattern ? `{ ${names} }` : `[${names}]`;
}

export function binding(p: Parser): BindingName {
    const token = p.peek();
    if (token?.type === TokenType.IDENTIFIER) {
        p.advance();
        return p.buildIdentifierFromToken(token);
    }
    if (token?.type === TokenType.SYMBOL && token.value === "{") {
        return parseObjectBindingPattern(p);
    }
    if (token?.type === TokenType.SYMBOL && token.value === "[") {
        return parseArrayBindingPattern(p);
    }
    p.fail("Expected identifier in variable declaration", p.tokenAt(token));
}

function bindingItem(p: Parser, allowPropertyName: boolean): BindingElement {
    const firstToken = p.peek();
    let rest = false;
    let shorthand = false;
    if (firstToken?.type === TokenType.SYMBOL && firstToken.value === "...") {
        p.advance();
        rest = true;
    }
    let propertyName: BindingElement["propertyName"];
    let name: BindingName;
    let computed = false;
    if (allowPropertyName && !rest) {
        const property = objectKey(p);
        computed = property.computed;
        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ":") {
            p.advance();
            propertyName = property.key;
            name = binding(p);
        } else if (!computed && property.key instanceof Identifier) {
            name = property.key;
            shorthand = true;
        } else {
            p.fail("Expected ':' after property name in binding pattern", p.tokenAt(separator));
        }
    } else {
        name = binding(p);
        shorthand = allowPropertyName && name instanceof Identifier;
    }
    let annotation: Identifier | undefined;
    const typeSeparator = allowPropertyName ? "::" : ":";
    if (!rest && p.language === "vexa" && p.peek()?.type === TokenType.SYMBOL && p.peek()?.value === typeSeparator) {
        p.advance();
        annotation = typeAnnotation(p);
    }
    let initializer: Expr | undefined;
    if (!rest && p.is("=")) {
        p.advance();
        initializer = parseAssignment(p);
    }
    const element: BindingElement = new BindingElement(name);
    if (propertyName) element.propertyName = propertyName;
    if (computed) element.computed = true;
    if (annotation) element.typeAnnotation = annotation;
    if (shorthand) element.shorthand = true;
    if (rest) element.rest = true;
    if (initializer) element.initializer = initializer;
    return p.attachNodeBounds(element, firstToken, p.getLastReadToken() ?? firstToken);
}

function parseObjectBindingPattern(p: Parser): ObjectBindingPattern {
    const open = p.advance();
    const elements: BindingElement[] = [];
    while (p.tokens.hasMore && !(p.is("}"))) {
        elements.push(bindingItem(p, true));
        if (!(p.is(","))) break;
        p.advance();
    }
    const close = p.advance();
    if (!(close?.type === TokenType.SYMBOL && close.value === "}")) p.fail("Expected '}' after object binding pattern", p.tokenAt(close));
    return p.attachNodeBounds(new ObjectBindingPattern(elements), open, close);
}

function parseArrayBindingPattern(p: Parser): ArrayBindingPattern {
    const open = p.advance();
    const elements: (BindingElement | BindingHole)[] = [];
    while (p.tokens.hasMore && !(p.is("]"))) {
        if (p.is(",")) {
            const comma = p.advance();
            elements.push(p.attachNodeBounds(new BindingHole(), comma, comma));
            continue;
        }
        elements.push(bindingItem(p, false));
        if (!(p.is(","))) break;
        p.advance();
    }
    const close = p.advance();
    if (!(close?.type === TokenType.SYMBOL && close.value === "]")) p.fail("Expected ']' after array binding pattern", p.tokenAt(close));
    return p.attachNodeBounds(new ArrayBindingPattern(elements), open, close);
}
