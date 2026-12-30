import { emitListElement, type Emitter } from "./emitter";
import {
  JsxAttribute, JsxAttributeLike, JsxChild, JsxExpressionContainer, JsxSpreadAttribute, JsxText
} from "compiler/syntax/ast";

export function jsxProperties(e: Emitter, attributes: JsxAttributeLike[]): string {
  if (attributes.length === 0) return "null";
  const properties = attributes.map((node): string => {
    if (node instanceof JsxSpreadAttribute) return `...${emitListElement(e, node.expression)}`;
    const attribute = node as JsxAttribute;
    const name = attribute.name;
    // A bare __proto__ sets the prototype instead of creating a prop.
    const key = name === "__proto__" ? '["__proto__"]' : /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
    const value = attribute.value;
    if (!value) return `${key}: true`;
    return `${key}: ${emitListElement(e, value instanceof JsxExpressionContainer ? value.expression : value)}`;
  });
  return `{ ${properties.join(", ")} }`;
}

export function jsxCall(e: Emitter, tag: string, props: string, children: JsxChild[]): string {
  const args = [tag, props];
  for (const child of children) {
    if (child instanceof JsxText) args.push(JSON.stringify(child.value));
    else args.push(emitListElement(e, child instanceof JsxExpressionContainer ? child.expression : child));
  }
  return `${e.jsxFactory}(${args.join(", ")})`;
}
