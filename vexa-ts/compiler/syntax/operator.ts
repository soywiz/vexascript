import { type Token, TokenType } from "../lexer/tokenizer";
import operatorNames from "../operator-names.json";
import type { FunctionParameter, FunctionStatement, OverloadableOperator } from "./ast";
import { type Parser, tokenWithValue } from "./parser";

// "operator" by itself is an ordinary identifier, including before "(".
export function overloadedName(p: Parser, name: Token): { name: Token; operator?: OverloadableOperator } {
    if (name.value !== "operator") return { name };
    const token = p.peek();
    if (token?.type !== TokenType.SYMBOL) return { name };
    let operator: OverloadableOperator;
    if (p.take("[")) {
        p.expect("]", "Expected ']' after 'operator['");
        operator = p.take("=") ? "[]=" : "[]";
    } else {
        if (!(token.value in OPERATOR_METHOD_NAMES)) return { name };
        operator = token.value as OverloadableOperator;
        p.advance();
    }
    const end = p.getLastReadToken()!.range.end;
    return { name: tokenWithValue(name, `operator${operator}`, name.range.start, end), operator };
}

/**
 * Replaces every run of non-identifier characters with `$` so a symbol or type
 * name can be embedded inside a JavaScript identifier (a mangled runtime name).
 */
export function sanitizeManglePart(text: string): string {
    const normalized = text.replace(/[^A-Za-z0-9]+/g, "$").replace(/^\$+|\$+$/g, "");
    return normalized.length > 0 ? normalized : "unknown";
}

// Emitter and implicit exports must use the same runtime names.
const OPERATOR_METHOD_NAMES: Partial<Record<OverloadableOperator, string>> = operatorNames;

/**
 * Base of the mangled runtime name for an overloadable operator, shared by the
 * emitter and the implicit export planner so both always agree.
 */
export function operatorBaseRuntimeName(operator: OverloadableOperator): string {
    return OPERATOR_METHOD_NAMES[operator] ?? `operator$${sanitizeManglePart(operator)}`;
}

function mangleParameters(parameters: readonly FunctionParameter[]): string {
    return parameters
        .filter(parameter => parameter.thisParameter !== true)
        .map(parameter => sanitizeManglePart(`${parameter.rest ? "rest " : ""}${parameter.typeAnnotation?.name ?? "unknown"}`))
        .join("$$") || "void";
}

export function overloadName(name: string, parameters: readonly FunctionParameter[]): string {
    return `${name}$$${mangleParameters(parameters)}`;
}

export function operatorRuntimeName(operator: OverloadableOperator, parameters: readonly FunctionParameter[]): string {
    return overloadName(operatorBaseRuntimeName(operator), parameters);
}

export function runtimeName(fn: FunctionStatement): string {
    if (!fn.receiverType) return fn.name.name;
    const base = fn.operator ? operatorRuntimeName(fn.operator, fn.parameters) : overloadName(fn.name.name, fn.parameters);
    return `${sanitizeManglePart(fn.receiverType.name)}$$${base}`;
}

export function extensionPropertyRuntimeName(receiverType: string, propertyName: string): string {
    return `${sanitizeManglePart(receiverType)}$$${sanitizeManglePart(propertyName)}`;
}

export function extensionPropertySetterRuntimeName(receiverType: string, propertyName: string): string {
    return `${extensionPropertyRuntimeName(receiverType, propertyName)}$set`;
}
