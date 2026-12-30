import { TokenType } from "../lexer/tokenizer";
import { ClassMethodMember, FunctionParameter, Identifier } from "./ast";
import { typeArgumentsFollowedBy } from "./expression";
import { type Parser, rethrowUnlessParseError } from "./parser";
import { receiverTypeSuffix } from "./receiver";
import { typeAnnotation } from "./types";

/**
 * Attempts to parse the head of an extension property declaration:
 * `<Receiver>[<TypeArgs>].<name>[: Type]`. Returns `null` (restoring the
 * token position) when the upcoming tokens are a regular variable
 * declaration. Any leading type parameters (`val <T> ...`) must be consumed
 * by the caller before invoking this method.
 */
export function tryParseExtensionPropertyHead(p: Parser): {
    receiverType: Identifier;
    receiverTypeArguments?: Identifier[];
    name: Identifier;
    typeAnnotation?: Identifier;
} | null {
    const checkpoint = p.tokens.offset;
    const restore = (): null => {
        p.rewind(checkpoint);
        return null;
    };

    const receiverToken = p.peek();
    if (receiverToken?.type !== TokenType.IDENTIFIER) {
        return null;
    }
    p.advance();

    const parsedReceiverType = receiverTypeSuffix(p, receiverToken);

    let receiverTypeArguments: Identifier[] | undefined;
    if (!parsedReceiverType && p.is("<")) {
        const parsed = typeArgumentsFollowedBy(p, ".");
        if (!parsed) {
            return restore();
        }
        receiverTypeArguments = parsed;
    }

    const dot = p.peek();
    if (!(dot?.type === TokenType.SYMBOL && dot.value === ".")) {
        return restore();
    }
    p.advance();

    const nameToken = p.advance();
    if (nameToken?.type !== TokenType.IDENTIFIER) {
        return restore();
    }

    let annotation: Identifier | undefined;
    if (p.take(":")) {
        try {
            annotation = typeAnnotation(p);
        } catch (error) {
            rethrowUnlessParseError(error);
            return restore();
        }
    }

    const receiverType = parsedReceiverType?.receiverType ?? p.buildIdentifierFromToken(receiverToken);
    const effectiveReceiverTypeArguments = parsedReceiverType?.receiverTypeArguments ?? receiverTypeArguments;
    return {
        receiverType,
        ...(effectiveReceiverTypeArguments ? { receiverTypeArguments: effectiveReceiverTypeArguments } : {}),
        name: p.buildIdentifierFromToken(nameToken),
        ...(annotation ? { typeAnnotation: annotation } : {})
    };
}

export function propertyAccessors(p: Parser,
    propertyName: Identifier,
    propertyType: Identifier | undefined
): ClassMethodMember[] {
    const openBrace = p.advance();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        p.fail("Expected '{' to start extension property accessor block", p.tokenAt(openBrace));
    }

    const accessors: ClassMethodMember[] = [];
    while (p.tokens.hasMore) {
        const peekToken = p.peek();
        if (peekToken?.type === TokenType.SYMBOL && peekToken.value === "}") {
            break;
        }
        if (peekToken?.type === TokenType.SYMBOL && peekToken.value === ";") {
            p.advance();
            continue;
        }

        const accessorKeyword = p.advance();
        if (
            accessorKeyword?.type !== TokenType.IDENTIFIER ||
            (accessorKeyword.value !== "get" && accessorKeyword.value !== "set")
        ) {
            p.fail("Expected 'get' or 'set' inside extension property accessor block", p.tokenAt(accessorKeyword));
        }

        if (accessorKeyword.value === "get") {
            const getterBody = p.is("=>")
                ? p.parseExpressionBodyAsBlock()
                : p.block();
            const getter: ClassMethodMember = new ClassMethodMember(getterBody, propertyName, [], undefined, "get");
            if (propertyType) {
                getter.returnType = propertyType;
            }
            p.attachNonEnumerableToken(getter, "accessorToken", accessorKeyword);
            accessors.push(p.attachNodeBounds(getter, accessorKeyword, p.getLastReadToken() ?? accessorKeyword));
        } else {
            let setterParameter: FunctionParameter;
            if (p.take("(")) {
                const parameterToken = p.advance();
                if (parameterToken?.type !== TokenType.IDENTIFIER) {
                    p.fail("Expected setter parameter name", p.tokenAt(parameterToken));
                }
                let parameterType: Identifier | undefined = propertyType;
                if (p.take(":")) {
                    parameterType = typeAnnotation(p);
                }
                const closeParen = p.advance();
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    p.fail("Expected ')' after setter parameter", p.tokenAt(closeParen));
                }
                const parameterName = p.buildIdentifierFromToken(parameterToken);
                setterParameter = p.attachNodeBounds(
                    new FunctionParameter(parameterName),
                    parameterToken,
                    p.getLastReadToken() ?? parameterToken
                );
                if (parameterType) {
                    setterParameter.typeAnnotation = parameterType;
                }
            } else {
                const newValueIdentifier = p.attachNodeBounds(
                    new Identifier("newValue"),
                    accessorKeyword,
                    accessorKeyword
                );
                setterParameter = p.attachNodeBounds(
                    new FunctionParameter(newValueIdentifier),
                    accessorKeyword,
                    accessorKeyword
                );
                if (propertyType) {
                    setterParameter.typeAnnotation = propertyType;
                }
            }

            const setterBody = p.block();
            const setter: ClassMethodMember = new ClassMethodMember(setterBody, propertyName, [setterParameter], undefined, "set");
            p.attachNonEnumerableToken(setter, "accessorToken", accessorKeyword);
            accessors.push(p.attachNodeBounds(setter, accessorKeyword, p.getLastReadToken() ?? accessorKeyword));
        }

        p.endStatement("block", p.getLastReadToken());
    }

    const closeBrace = p.advance();
    if (closeBrace?.type !== TokenType.SYMBOL || closeBrace.value !== "}") {
        p.fail("Expected '}' to close extension property accessor block", p.tokenAt(p.peek()));
    }

    if (accessors.length === 0) {
        p.fail("Accessor block must contain at least one 'get' or 'set'", p.tokenAt(closeBrace));
    }

    return accessors;
}
