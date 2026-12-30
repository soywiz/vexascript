import { type Token, TokenType } from "../lexer/tokenizer";
import operatorNames from "../operator-names.json";
import type { OverloadableOperator } from "./ast";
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
        if (!(token.value in operatorNames)) return { name };
        operator = token.value as OverloadableOperator;
        p.advance();
    }
    const end = p.getLastReadToken()!.range.end;
    return { name: tokenWithValue(name, `operator${operator}`, name.range.start, end), operator };
}
