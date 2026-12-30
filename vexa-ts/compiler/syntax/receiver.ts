import type { Token } from "../lexer/tokenizer";
import { Identifier } from "./ast";
import type { Parser } from "./parser";
import { parseTypeAnnotationSuffixText } from "./types";

export function receiverTypeSuffix(p: Parser, baseToken: Token): {
    receiverType: Identifier;
    receiverTypeArguments?: Identifier[];
} | null {
    if (!p.is("[")) {
        return null;
    }

    const suffix = parseTypeAnnotationSuffixText(p);
    const lastToken = p.getLastReadToken() ?? baseToken;
    if (/^(\[\])+$/.test(suffix)) {
        const elementType = p.attachNodeBounds(
            new Identifier(`${baseToken.value}${suffix.slice(2)}`),
            baseToken,
            lastToken
        );
        return {
            receiverType: p.attachNodeBounds(new Identifier("Array"), baseToken, lastToken),
            receiverTypeArguments: [elementType]
        };
    }

    return {
        receiverType: p.attachNodeBounds(
            new Identifier(`${baseToken.value}${suffix}`),
            baseToken,
            lastToken
        )
    };
}
