import { isEofToken, typeTokenText } from "../lexer/tokenHelpers";
import { type Token, TokenType } from "../lexer/tokenizer";
import {
    type Expr, type FunctionDeclarationKind, Identifier, type InterfaceMember, InterfaceMethodMember,
    InterfacePropertyMember, InterfaceStatement, TypeAliasStatement, type VariableDeclarationKind
} from "./ast";
import { classMemberModifierLooksLikeName } from "./class";
import type { Parser } from "./parser";
import { typeAngleDepthAfterSymbol, returnAnnotation, typeAnnotation, typeParameters } from "./types";

export function typeAlias(p: Parser, declared: boolean = false): TypeAliasStatement {
    const typeKeyword = p.advance();
    if (typeKeyword?.type !== TokenType.IDENTIFIER || typeKeyword.value !== "type") {
        p.fail("Expected type alias declaration", p.tokenAt(typeKeyword));
    }

    const nameToken = p.advance();
    if (nameToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected type alias name after 'type'", p.tokenAt(nameToken));
    }

    const generics = typeParameters(p);

    const equalsToken = p.advance();
    if (equalsToken?.type !== TokenType.SYMBOL || equalsToken.value !== "=") {
        p.fail("Expected '=' in type alias declaration", p.tokenAt(equalsToken));
    }

    const targetType = typeAnnotation(p);
    const statement: TypeAliasStatement = new TypeAliasStatement(p.buildIdentifierFromToken(nameToken), targetType);
    if (declared) {
        statement.declared = true;
    }
    if (generics.length > 0) {
        statement.typeParameters = generics;
    }
    return p.attachNodeBounds(statement, typeKeyword, targetType.lastToken ?? p.getLastReadToken() ?? typeKeyword);
}

export function parseDeclareTypeAliasStatement(p: Parser): TypeAliasStatement {
    const declareKeyword = p.advance();
    if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
        p.fail("Expected 'declare' before type alias declaration", p.tokenAt(declareKeyword));
    }

    const statement = typeAlias(p, true);
    statement.declared = true;
    return p.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? p.getLastReadToken() ?? declareKeyword);
}

export function parseDeclareInterfaceStatement(p: Parser): InterfaceStatement {
    const declareKeyword = p.advance();
    if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
        p.fail("Expected 'declare' before interface declaration", p.tokenAt(declareKeyword));
    }

    const interfaceKeyword = p.peek();
    if (interfaceKeyword?.type !== TokenType.IDENTIFIER || interfaceKeyword.value !== "interface") {
        p.fail("Expected 'interface' after 'declare'", p.tokenAt(interfaceKeyword));
    }

    const statement = interfaceStatement(p, true);
    statement.declared = true;

    const maybeSemicolon = p.peek();
    if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
        p.advance();
    }

    return p.attachNodeBounds(statement, declareKeyword, p.getLastReadToken() ?? declareKeyword);
}

export function interfaceStatement(p: Parser, declared: boolean = false): InterfaceStatement {
    const interfaceKeyword = p.advance();
    if (interfaceKeyword?.type !== TokenType.IDENTIFIER || interfaceKeyword.value !== "interface") {
        p.fail("Expected interface declaration statement", p.tokenAt(interfaceKeyword));
    }

    const interfaceNameToken = p.advance();
    if (interfaceNameToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected interface name after 'interface'", p.tokenAt(interfaceNameToken));
    }

    const generics = typeParameters(p);

    let extendsTypes: Identifier[] | undefined;
    if (p.take("extends")) {
        extendsTypes = [];
        while (p.tokens.hasMore) {
            extendsTypes.push(typeAnnotation(p));

            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                p.advance();
                continue;
            }
            break;
        }
    }

    const buildInterfaceStatement = (members: InterfaceMember[]): InterfaceStatement => {
        const statement: InterfaceStatement = new InterfaceStatement(p.buildIdentifierFromToken(interfaceNameToken), members);
        if (declared) {
            statement.declared = true;
        }
        if (generics.length > 0) {
            statement.typeParameters = generics;
        }
        if (extendsTypes && extendsTypes.length > 0) {
            statement.extendsTypes = extendsTypes;
        }
        return statement;
    };

    const openBrace = p.peek();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        if (p.language === "vexa") {
            return p.attachNodeBounds(buildInterfaceStatement([]), interfaceKeyword, p.getLastReadToken() ?? interfaceKeyword);
        }
        p.fail("Expected '{' to start interface body", p.tokenAt(openBrace));
    }
    p.advance();

    const members: InterfaceMember[] = [];
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (isEofToken(token)) {
            p.fail("Expected '}' to close interface body", p.tokenAt(openBrace), "block");
        }
        if (token?.type === TokenType.SYMBOL && token.value === "}") {
            p.advance();
            return p.attachNodeBounds(buildInterfaceStatement(members), interfaceKeyword, p.getLastReadToken() ?? interfaceKeyword);
        }

        if (token?.type === TokenType.SYMBOL && token.value === ";") {
            p.advance();
            continue;
        }

        const anonymousCallTypeParameters = p.is("<")
            ? typeParameters(p)
            : [];
        if (p.is("(")) {
            const openParen = p.advance()!;
            const parameters = p.parameters();
            const closeParen = p.advance();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                p.fail("Expected ')' after interface call signature parameters", p.tokenAt(closeParen));
            }

            let returnType: Identifier | undefined;
            if (p.take(":")) {
                returnType = returnAnnotation(p);
            }

            const memberName = p.attachNodeBounds(
                new Identifier("call"),
                openParen,
                openParen
            );
            const member: InterfaceMethodMember = new InterfaceMethodMember(memberName, parameters);
            if (anonymousCallTypeParameters.length > 0) {
                member.typeParameters = anonymousCallTypeParameters;
            }
            if (returnType) {
                member.returnType = returnType;
            }
            members.push(p.attachNodeBounds(member, openParen, p.getLastReadToken() ?? openParen));
            p.endStatement("block", p.getLastReadToken());
            continue;
        }
        if (anonymousCallTypeParameters.length > 0) {
            p.fail("Expected '(' after interface call signature type parameters", p.tokenAt(p.peek()));
        }

        if (isUnsupportedInterfaceMemberStart(p)) {
            skipUnsupportedInterfaceMember(p);
            consumeOptionalTypeMemberSeparator(p);
            continue;
        }

        // Documentation belongs to the first modifier. Keep the name's
        // own bounds separate for navigation and renaming.
        const interfaceMemberStartToken = p.peek();
        if (
            p.is("readonly") &&
            p.peek(1) &&
            (
                [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(p.peek(1)!.type)
                || (p.peek(1)!.type === TokenType.SYMBOL && p.peek(1)!.value === "[")
            )
        ) {
            p.advance();
        }

        let propertyDeclarationKind: VariableDeclarationKind | undefined;
        let functionDeclarationKeyword: Token | undefined;
        if (p.language === "vexa" && p.peek()?.type === TokenType.IDENTIFIER && !classMemberModifierLooksLikeName(p)) {
            const keywordValue = p.peek()!.value;
            if (p.canStartVariable(keywordValue)) {
                propertyDeclarationKind = p.advance()!.value as VariableDeclarationKind;
            } else if (p.functionKeyword(keywordValue)) {
                functionDeclarationKeyword = p.advance()!;
            }
        }

        let accessorKind: "get" | "set" | undefined;
        let memberNameToken = p.advance();
        let computedMemberKey: Expr | undefined;
        let computedMemberCloseBracket: Token | undefined;
        let interfaceIndexSignatureType: Identifier | undefined;
        if (memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "[") {
            const indexParameterToken = p.peek();
            const indexColonToken = p.peek(1);
            if (
                indexParameterToken?.type === TokenType.IDENTIFIER &&
                indexColonToken?.type === TokenType.SYMBOL &&
                indexColonToken.value === ":"
            ) {
                p.advance();
                p.advance();
                interfaceIndexSignatureType = typeAnnotation(p);
                computedMemberCloseBracket = p.advance();
                if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
                    p.fail("Expected ']' after interface index signature", p.tokenAt(computedMemberCloseBracket));
                }
            } else {
                computedMemberKey = p.parseExpressionOrThrow();
                computedMemberCloseBracket = p.advance();
                if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
                    p.fail("Expected ']' after computed interface member name", p.tokenAt(computedMemberCloseBracket));
                }
            }
            memberNameToken = undefined;
        }
        if (
            memberNameToken?.type === TokenType.IDENTIFIER &&
            (memberNameToken.value === "get" || memberNameToken.value === "set") &&
            p.peek() &&
            [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(p.peek()!.type)
        ) {
            accessorKind = memberNameToken.value as "get" | "set";
            memberNameToken = p.advance();
        }
        if (
            !computedMemberKey &&
            !interfaceIndexSignatureType &&
            (!memberNameToken || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(memberNameToken.type))
        ) {
            p.fail("Expected interface member name", p.tokenAt(memberNameToken));
        }
        let memberName = interfaceIndexSignatureType
            ? `[${interfaceIndexSignatureType.name}]`
            : computedMemberKey
                ? `[${p.computedMemberKeyText(computedMemberKey)}]`
                : typeTokenText(memberNameToken!);
        if (
            !computedMemberKey &&
            !interfaceIndexSignatureType &&
            memberNameToken?.type === TokenType.IDENTIFIER &&
            memberNameToken.value === "abstract" &&
            p.is("new")
        ) {
            memberNameToken = p.advance()!;
            memberName = "constructor";
        } else if (!computedMemberKey && !interfaceIndexSignatureType && memberNameToken?.type === TokenType.IDENTIFIER && memberNameToken.value === "new") {
            memberName = "constructor";
        }
        let optionalMember = false;
        if (p.take("?")) {
            optionalMember = true;
        }

        const methodTypeParameters = typeParameters(p);
        if (p.take("(")) {
            const parameters = p.parameters();
            const closeParen = p.advance();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                p.fail("Expected ')' after interface method parameters", p.tokenAt(closeParen));
            }

            let returnType: Identifier | undefined;
            if (p.take(":")) {
                returnType = returnAnnotation(p);
            }

            const member: InterfaceMethodMember = new InterfaceMethodMember(computedMemberKey
                    ? p.buildComputedMemberIdentifier(computedMemberKey, computedMemberKey.firstToken, computedMemberCloseBracket!)
                    : p.attachNodeBounds(new Identifier(memberName), memberNameToken, memberNameToken), parameters);
            if (computedMemberKey) {
                member.computed = true;
                member.computedKey = computedMemberKey;
            }
            if (functionDeclarationKeyword) {
                member.declarationKind = functionDeclarationKeyword.value as FunctionDeclarationKind;
                p.attachNonEnumerableToken(member, "declarationKeywordToken", functionDeclarationKeyword);
            }
            if (accessorKind) {
                member.accessorKind = accessorKind;
            }
            if (optionalMember) {
                member.optional = true;
            }
            if (methodTypeParameters.length > 0) {
                member.typeParameters = methodTypeParameters;
            }
            if (returnType) {
                member.returnType = returnType;
            }
            members.push(p.attachNodeBounds(
                member,
                interfaceMemberStartToken,
                p.getLastReadToken() ?? memberNameToken
            ));
            p.endStatement("block", p.getLastReadToken());
            continue;
        }

        if (computedMemberKey) {
            p.fail("Computed interface properties are not supported; computed interface members must be methods", p.tokenAt(computedMemberKey.firstToken));
        }

        if (methodTypeParameters.length > 0) {
            p.fail("Expected '(' after interface method type parameters", p.tokenAt(p.peek()));
        }

        if (!(p.is(":"))) {
            p.fail("Expected ':' after interface property name", p.tokenAt(p.peek()));
        }
        p.advance();
        const propertyType = typeAnnotation(p);
        const propertyMember: InterfacePropertyMember = new InterfacePropertyMember(p.attachNodeBounds(
                new Identifier(memberName),
                interfaceIndexSignatureType?.firstToken ?? memberNameToken,
                interfaceIndexSignatureType?.lastToken ?? memberNameToken
            ), propertyType);
        if (propertyDeclarationKind) {
            propertyMember.declarationKind = propertyDeclarationKind;
        }
        if (optionalMember) {
            propertyMember.optional = true;
        }
        members.push(
            p.attachNodeBounds(
                propertyMember,
                interfaceMemberStartToken ?? interfaceIndexSignatureType?.firstToken ?? memberNameToken,
                p.getLastReadToken() ?? interfaceMemberStartToken ?? interfaceIndexSignatureType?.lastToken ?? memberNameToken
            )
        );
        p.endStatement("block", p.getLastReadToken());
    }

    p.fail("Expected '}' to close interface body", p.tokenAt(openBrace), "block");
}

function isUnsupportedInterfaceMemberStart(p: Parser): boolean {
    const token = p.peek();
    const next = p.peek(1);
    if (!token) {
        return false;
    }
    if (token.type === TokenType.SYMBOL && token.value === "<") {
        return true;
    }
    if (token.type === TokenType.SYMBOL && token.value === "[") {
        return !(isComputedInterfaceMethodStart(p) || isInterfaceIndexSignatureStart(p, 0));
    }
    if (token.type === TokenType.IDENTIFIER && token.value === "readonly" && next?.type === TokenType.SYMBOL && next.value === "[") {
        return !isInterfaceIndexSignatureStart(p, 1);
    }
    return false;
}

function isInterfaceIndexSignatureStart(p: Parser, bracketOffset: number): boolean {
    const identifierToken = p.peek(bracketOffset + 1);
    const colonToken = p.peek(bracketOffset + 2);
    return identifierToken?.type === TokenType.IDENTIFIER && colonToken?.type === TokenType.SYMBOL && colonToken.value === ":";
}

function isComputedInterfaceMethodStart(p: Parser): boolean {
    let bracketDepth = 0;
    for (let offset = 0; p.peek(offset); offset += 1) {
        const token = p.peek(offset);
        if (!token) {
            return false;
        }
        if (token.type === TokenType.SYMBOL && token.value === "[") {
            bracketDepth += 1;
        } else if (token.type === TokenType.SYMBOL && token.value === "]") {
            bracketDepth -= 1;
            if (bracketDepth === 0) {
                const after = p.peek(offset + 1);
                return after?.type === TokenType.SYMBOL && after.value === "(";
            }
        }
    }
    return false;
}

function skipUnsupportedInterfaceMember(p: Parser): void {
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let angleDepth = 0;
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (!token) {
            return;
        }
        if (token.type === TokenType.SYMBOL) {
            if (token.value === "(") parenDepth += 1;
            else if (token.value === ")") parenDepth -= 1;
            else if (token.value === "[") bracketDepth += 1;
            else if (token.value === "]") bracketDepth -= 1;
            else if (token.value === "{") braceDepth += 1;
            else if (token.value === "}") {
                if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
                    return;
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
                return;
            }
        }
        p.advance();
    }
}

function consumeOptionalTypeMemberSeparator(p: Parser): void {
    if (p.peek()?.type === TokenType.SYMBOL && (p.peek()?.value === ";" || p.peek()?.value === ",")) {
        p.advance();
    }
}
