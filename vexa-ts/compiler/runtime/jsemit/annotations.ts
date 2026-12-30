import { overloadName, runtimeName } from "compiler/syntax/operator";
import { emitListElement, emitObjectPropertyKey, type Emitter } from "./emitter";
import {
  type BindingElement, BindingHole, type BindingName, CallExpression, FunctionParameter, FunctionStatement, Identifier,
  ObjectBindingPattern
} from "compiler/syntax/ast";

export interface JavaScriptImplementationInfo {
  template: string;
  parameters: FunctionParameter[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function inlineCall(e: Emitter, call: CallExpression): string | null {
  if (call.optional === true || !(call.callee instanceof Identifier)) {
    return null;
  }
  const implementation = e.javaScriptImplementations.get((call.callee as Identifier).name);
  if (!implementation) {
    return null;
  }

  let emitted = implementation.template;
  const parameters = implementation.parameters.filter((parameter) => parameter.thisParameter !== true);
  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = parameters[index]!;
    if (!(parameter.name instanceof Identifier)) {
      continue;
    }
    const argument = call.args[index] ?? parameter.defaultValue;
    const replacement = argument ? `(${emitListElement(e, argument)})` : "undefined";
    emitted = emitted.replace(new RegExp(`\\b${escapeRegExp(parameter.name.name)}\\b`, "g"), replacement);
  }
  return emitted;
}

export function annotatedName(e: Emitter, name: string): string {
  return e.jsNames.get(name) ?? name;
}

function emitBindingElement(e: Emitter, element: BindingElement, objectPattern: boolean): string {
  const rest = element.rest ? "..." : "";
  const name = bindingName(e, element.name);
  const property = objectPattern && element.propertyName
    ? `${emitObjectPropertyKey(e, element.propertyName, element.computed)}: `
    : "";
  const initializer = element.initializer ? ` = ${emitListElement(e, element.initializer)}` : "";
  return `${rest}${property}${name}${initializer}`;
}

export function bindingName(e: Emitter, binding: BindingName): string {
  if (binding instanceof Identifier) return annotatedName(e, binding.name);
  if (binding instanceof ObjectBindingPattern) {
    return `{ ${binding.elements.map((element) => emitBindingElement(e, element, true)).join(", ")} }`;
  }
  const elements = binding.elements.map((element) => element instanceof BindingHole ? "" : emitBindingElement(e, element, false)).join(", ");
  const trailingHole = binding.elements.at(-1) instanceof BindingHole ? "," : "";
  return `[${elements}${trailingHole}]`;
}

export function functionName(e: Emitter, fn: FunctionStatement): string {
  if (fn.receiverType) return runtimeName(fn);
  const name = fn.name.name;
  const overloads = e.overloads.get(name);
  return e.jsNames.get(name) ?? (overloads && overloads.length > 1 ? overloadName(name, fn.parameters) : name);
}
