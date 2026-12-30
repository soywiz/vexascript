import { hasLineBreakBetween, isClassMemberModifier, isEofToken } from "../lexer/tokenHelpers";
import { type Token, TokenType } from "../lexer/tokenizer";
import { annotationApplications } from "./annotations";
import {
    type AnnotationApplication, BlockStatement, ClassDelegate, ClassExpression, ClassFieldMember,
    ClassInitBlock, type ClassMember, ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement,
    type Expr, type FunctionDeclarationKind, FunctionParameter, Identifier, IntLiteral, MemberExpression,
    StringLiteral, type VariableDeclarationKind
} from "./ast";
import {
    callArguments, parseAssignment, parsePropertyReferencePostfix, primary, typeArgumentsFollowedBy
} from "./expression";
import { parseObjectLiteral } from "./object";
import { overloadedName } from "./operator";
import { type Parser, tokenWithValue } from "./parser";
import { parseUnionTypeAnnotationText, returnAnnotation, typeAnnotation, typeParameters } from "./types";

// Parses a class heritage type (the operand of `extends`/`implements`).
// Stop before a following `extends` so a
// surplus `extends`/`implements` clause is not mis-parsed as a conditional
// type (`A extends B ? ... : ...`).
function heritageType(p: Parser): Identifier {
    const firstToken = p.peek();
    const typeName = parseUnionTypeAnnotationText(p);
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

function classLike(p: Parser, options: {
    declared?: boolean;
    expression?: boolean;
    classKeyword?: Token;
} = {}): ClassStatement | ClassExpression {
    const declared = options.declared ?? false;
    const expression = options.expression ?? false;
    let classKeyword: Token | undefined = options.classKeyword ?? p.advance();
    let isAbstractClass = false;
    const startToken = classKeyword;
    if (!options.classKeyword && classKeyword?.type === TokenType.IDENTIFIER && classKeyword.value === "abstract") {
        isAbstractClass = true;
        classKeyword = p.advance();
    }
    if (classKeyword?.type !== TokenType.IDENTIFIER || classKeyword.value !== "class") {
        p.fail("Expected class declaration statement", p.tokenAt(classKeyword));
    }

    let className: Identifier | undefined;
    const classNameToken = p.peek();
    if (
        classNameToken?.type === TokenType.IDENTIFIER &&
        classNameToken.value !== "extends" &&
        classNameToken.value !== "implements"
    ) {
        p.advance();
        className = p.buildIdentifierFromToken(classNameToken);
    } else if (!expression) {
        p.fail("Expected class name after 'class'", p.tokenAt(classNameToken));
    }

    const generics = typeParameters(p);

    let primaryConstructorParameters: ClassPrimaryConstructorParameter[] | undefined;
    if (p.is("(")) {
        if (p.language !== "vexa") {
            p.fail("Class primary constructor syntax is only available in VexaScript mode", p.tokenAt());
        }

        p.advance();
        primaryConstructorParameters = primaryParameters(p);

        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after class primary constructor parameters", p.tokenAt(closeParen));
        }
    }

    let extendsType: Identifier | undefined;
    let extendsArguments: Expr[] | undefined;
    let extendsArgumentsCloseParen: Token | undefined;
    let implementsTypes: Identifier[] | undefined;
    const classDelegates: ClassDelegate[] = [];

    if (p.language === "vexa" && p.is(":")) {
        p.advance();
        const colonTypes: Identifier[] = [];
        while (p.tokens.hasMore) {
            const annotation = typeAnnotation(p);
            if (
                colonTypes.length === 0 &&
                p.is("(")
            ) {
                const parsedArguments = callArguments(p);
                extendsArguments = parsedArguments.args;
                extendsArgumentsCloseParen = parsedArguments.close;
            }
            if (p.is("by")) {
                const byToken = p.advance()!;
                const delegateExpression = parseClassDelegateExpression(p);
                classDelegates.push(p.attachNodeBounds(new ClassDelegate(annotation, delegateExpression), annotation.firstToken, delegateExpression.lastToken ?? p.getLastReadToken() ?? byToken));
            }
            colonTypes.push(annotation);
            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                p.advance();
                continue;
            }
            break;
        }
        if (colonTypes.length > 0) {
            extendsType = colonTypes[0];
            if (colonTypes.length > 1) {
                implementsTypes = colonTypes.slice(1);
            }
        }
    }

    // Parse any number of `extends`/`implements` clauses, in any order, so
    // the input stays well-formed even when it has surplus clauses. Only the
    // first `extends` and the first `implements` are kept as the canonical
    // heritage; the rest are recorded as extras and flagged semantically.
    const extraExtendsTypes: Identifier[] = [];
    const extraImplementsTypes: Identifier[] = [];
    while (
        p.peek()?.type === TokenType.IDENTIFIER &&
        (p.peek()?.value === "extends" || p.peek()?.value === "implements")
    ) {
        const keyword = p.advance()!.value;
        if (keyword === "extends") {
            const annotation = heritageType(p);
            if (extendsType === undefined) {
                extendsType = annotation;
                if (p.is("(")) {
                    const parsedArguments = callArguments(p);
                    extendsArguments = parsedArguments.args;
                    extendsArgumentsCloseParen = parsedArguments.close;
                }
            } else {
                extraExtendsTypes.push(annotation);
            }
            continue;
        }
        const clauseTypes: Identifier[] = [];
        while (p.tokens.hasMore) {
            const annotation = heritageType(p);
            if (p.is("by")) {
                const byToken = p.advance()!;
                const delegateExpression = parseClassDelegateExpression(p);
                classDelegates.push(p.attachNodeBounds(new ClassDelegate(annotation, delegateExpression), annotation.firstToken, delegateExpression.lastToken ?? p.getLastReadToken() ?? byToken));
            }
            clauseTypes.push(annotation);

            const separator = p.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                p.advance();
                continue;
            }
            break;
        }
        if (implementsTypes === undefined || implementsTypes.length === 0) {
            implementsTypes = clauseTypes;
        } else {
            extraImplementsTypes.push(...clauseTypes);
        }
    }

    const initBlocks: ClassInitBlock[] = [];
    const buildClassLike = (members: ClassMember[]): ClassStatement | ClassExpression => {
        const declaration = expression
            ? new ClassExpression(members)
            : new ClassStatement(className!, members);
        if (declared) {
            (declaration as ClassStatement).declared = true;
        }
        if (isAbstractClass) {
            declaration.abstract = true;
        }
        if (className) {
            declaration.name = className;
        }
        if (generics.length > 0) {
            declaration.typeParameters = generics;
        }
        if (extendsType) {
            declaration.extendsType = extendsType;
        }
        if (extendsArguments !== undefined) {
            declaration.extendsArguments = extendsArguments;
        }
        if (extendsArgumentsCloseParen) {
            p.attachNonEnumerableToken(declaration, "extendsArgumentsCloseParen", extendsArgumentsCloseParen);
        }
        if (implementsTypes && implementsTypes.length > 0) {
            declaration.implementsTypes = implementsTypes;
        }
        if (extraExtendsTypes.length > 0) {
            declaration.extraExtendsTypes = extraExtendsTypes;
        }
        if (extraImplementsTypes.length > 0) {
            declaration.extraImplementsTypes = extraImplementsTypes;
        }
        if (classDelegates.length > 0) {
            declaration.classDelegates = classDelegates;
        }
        if (primaryConstructorParameters !== undefined) {
            declaration.primaryConstructorParameters = primaryConstructorParameters;
        }
        if (initBlocks.length > 0) {
            declaration.initBlocks = initBlocks;
        }
        return declaration;
    };

    const openBrace = p.peek();
    if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
        if (p.language === "vexa" && !expression) {
            return p.attachNodeBounds(buildClassLike([]), startToken, p.getLastReadToken() ?? classKeyword);
        }

        p.fail("Expected '{' to start class body", p.tokenAt(openBrace));
    }
    p.advance();

    const members: ClassMember[] = [];
    while (p.tokens.hasMore) {
        const token = p.peek();
        if (isEofToken(token)) {
            p.fail("Expected '}' to close class body", p.tokenAt(openBrace), "block");
        }
        if (token?.type === TokenType.SYMBOL && token.value === "}") {
            p.advance();
            return p.attachNodeBounds(buildClassLike(members), startToken, p.getLastReadToken() ?? classKeyword);
        }

        if (token?.type === TokenType.SYMBOL && token.value === ";") {
            p.advance();
            continue;
        }

        if (
            p.language === "vexa" &&
            token?.type === TokenType.IDENTIFIER &&
            token.value === "init" &&
            p.is("{", 1)
        ) {
            const initKeyword = p.advance()!;
            const body = p.block();
            initBlocks.push(p.attachNodeBounds(new ClassInitBlock(body), initKeyword, body.lastToken ?? initKeyword));
            p.endStatement("block", p.getLastReadToken());
            continue;
        }

        const parsedMembers = parseClassMember(p, declared);
        members.push(...parsedMembers);
        const last = parsedMembers[parsedMembers.length - 1];
        const body = last instanceof ClassMethodMember && !last.missingBody ? last.body : undefined;
        p.endStatement("block", p.getLastReadToken(), body);
    }

    p.fail("Expected '}' to close class body", p.tokenAt(openBrace), "block");
}

export function parseClassExpression(p: Parser, classKeyword: Token): ClassExpression {
    return classLike(p, { expression: true, classKeyword }) as ClassExpression;
}

export function newTarget(p: Parser, newKeyword?: Token): {
    callee: Expr;
    arguments?: Expr[];
    typeArguments?: Identifier[];
    lastToken?: Token;
} {
    let expr: Expr;
    if (newKeyword && p.is(".")) {
        const dotToken = p.advance();
        const propertyToken = p.advance();
        if (propertyToken?.type !== TokenType.IDENTIFIER || propertyToken.value !== "target") {
            p.fail("Expected 'target' after 'new.'", p.tokenAt(propertyToken ?? dotToken));
        }
        const metaObject = p.attachNodeBounds(
            new Identifier("new"),
            newKeyword,
            newKeyword
        );
        expr = p.attachNodeBounds(
            new MemberExpression(metaObject, p.buildIdentifierFromToken(propertyToken), false),
            newKeyword,
            propertyToken
        );
    } else {
        expr = primary(p);
    }
    let pendingTypeArguments: Identifier[] | undefined;

    while (p.tokens.hasMore) {
        const token = p.peek();

        if (token?.type === TokenType.SYMBOL && token.value === "<") {
            const parsedTypeArguments = typeArgumentsFollowedBy(p, "(");
            if (parsedTypeArguments) {
                pendingTypeArguments = parsedTypeArguments;
                continue;
            }
        }

        if (token?.type === TokenType.SYMBOL && token.value === "?." && p.is("[", 1)) {
            p.advance();
            p.advance();
            const property = p.parseExpressionOrThrow();
            const close = p.advance();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                p.fail("Expected ']' after optional computed member access", p.tokenAt(close));
            }

            expr = new MemberExpression(expr, property, true, true);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "::") {
            if (hasLineBreakBetween(expr.lastToken, token)) {
                break;
            }
            expr = parsePropertyReferencePostfix(p, expr, token);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && (token.value === "." || token.value === "?." || token.value === "!.")) {
            p.advance();
            const property: Token | undefined = p.tryParsePrivateIdentifierToken() ?? p.advance() ?? undefined;
            if (property?.type !== TokenType.IDENTIFIER) {
                p.fail(
                    `Expected identifier after '${token.value}'`,
                    p.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token)
                );
            }

            expr = new MemberExpression(expr, p.buildIdentifierFromToken(property), false, token.value === "?." ? true : undefined, token.value === "!." ? true : undefined);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, property);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "[") {
            if (hasLineBreakBetween(expr.lastToken, token)) {
                break;
            }
            p.advance();
            const property = p.parseExpressionOrThrow();
            const close = p.advance();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                p.fail("Expected ']' after computed member access", p.tokenAt(close));
            }

            expr = new MemberExpression(expr, property, true);
            p.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
            continue;
        }

        if (token?.type === TokenType.SYMBOL && token.value === "(") {
            const parsedArguments = callArguments(p);
            const args = parsedArguments.args;
            const close = parsedArguments.close;
            return {
                callee: expr,
                arguments: args,
                ...(pendingTypeArguments ? { typeArguments: pendingTypeArguments } : {}),
                ...(close ? { lastToken: close } : {})
            };
        }

        break;
    }

    return {
        callee: expr,
        ...(pendingTypeArguments ? { typeArguments: pendingTypeArguments } : {}),
        ...(expr.lastToken ? { lastToken: expr.lastToken } : {})
    };
}

export function parseDeclareClassStatement(p: Parser): ClassStatement {
    const declareKeyword = p.advance();
    if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
        p.fail("Expected 'declare' before class declaration", p.tokenAt(declareKeyword));
    }

    const classKeyword = p.peek();
    if (classKeyword?.type !== TokenType.IDENTIFIER || (classKeyword.value !== "class" && !p.startsClass())) {
        p.fail("Expected 'class' or 'abstract class' after 'declare'", p.tokenAt(classKeyword));
    }

    const statement = classStatement(p, true);
    statement.declared = true;

    const maybeSemicolon = p.peek();
    if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
        p.advance();
    }

    return p.attachNodeBounds(statement, declareKeyword, p.getLastReadToken() ?? declareKeyword);
}

function parseClassMember(p: Parser, allowSignatureOnly: boolean = false): ClassMember[] {
    const annotations = annotationApplications(p);
    const members = parseClassMemberDeclaration(p, allowSignatureOnly);
    if (annotations.length > 0) {
        for (const annotation of annotations) {
            if (annotation.name.name !== "FFIName") continue;
            if (members.some((member) => !(member instanceof ClassMethodMember))) {
                p.fail("'@FFIName' can only be applied to a class method", p.tokenAt(annotation.name.firstToken));
            }
            if (annotation.args.length !== 1 || !(annotation.args[0] instanceof StringLiteral)) {
                p.fail("Expected a single string argument in '@FFIName'", p.tokenAt(annotation.args[0]?.firstToken));
            }
        }
        for (const member of members) {
            const existingAnnotations: AnnotationApplication[] = member.annotations ?? [];
            member.annotations = [...existingAnnotations, ...annotations];
        }
        const firstMember = members[0];
        if (firstMember) {
            p.attachNodeBounds(firstMember, annotations[0]?.firstToken, firstMember.lastToken);
        }
    }
    return members;
}

function parseClassMemberDeclaration(p: Parser, allowSignatureOnly: boolean = false): ClassMember[] {
    const firstToken = p.peek();
    let memberStartToken = firstToken;
    let isOverrideMember = false;
    let accessModifier: ClassMember["accessModifier"] | undefined;
    let isReadonlyMember = false;
    let readonlyToken: Token | undefined;
    let isStaticMember = false;
    let isAbstractMember = false;
    let isDeclaredMember = false;
    let isAsyncMember = false;
    let isSyncMember = false;

    while (p.peek()?.type === TokenType.IDENTIFIER && isClassMemberModifier(p.peek()!.value)) {
        if (classMemberModifierLooksLikeName(p)) {
            break;
        }
        const modifierToken = p.advance()!;
        memberStartToken ??= modifierToken;
        if (modifierToken.value === "override") {
            isOverrideMember = true;
        } else if (modifierToken.value === "public" || modifierToken.value === "private" || modifierToken.value === "protected") {
            accessModifier = modifierToken.value;
        } else if (modifierToken.value === "readonly") {
            isReadonlyMember = true;
            readonlyToken = modifierToken;
        } else if (modifierToken.value === "static") {
            isStaticMember = true;
        } else if (modifierToken.value === "abstract") {
            isAbstractMember = true;
        } else if (modifierToken.value === "declare") {
            isDeclaredMember = true;
        } else if (modifierToken.value === "async") {
            isAsyncMember = true;
        } else if (modifierToken.value === "sync") {
            isSyncMember = true;
        }
    }

    let fieldDeclarationKind: VariableDeclarationKind | undefined;
    let uncheckedInitialization = false;
    let functionDeclarationKeyword: Token | undefined;
    if (p.language === "vexa" && p.peek()?.type === TokenType.IDENTIFIER) {
        const keywordValue = p.peek()!.value;
        if (p.canStartVariable(keywordValue) &&
            (!classMemberModifierLooksLikeName(p) || (keywordValue === "var" &&
                p.peek(1)?.value === "!" && p.peek(2)?.type === TokenType.IDENTIFIER))) {
            const declarationKeyword = p.advance()!;
            memberStartToken ??= declarationKeyword;
            fieldDeclarationKind = declarationKeyword.value as VariableDeclarationKind;
            if (
                fieldDeclarationKind === "var" &&
                p.is("!")
            ) {
                p.advance();
                uncheckedInitialization = true;
            }
            if (fieldDeclarationKind === "val" || fieldDeclarationKind === "const") {
                isReadonlyMember = true;
                readonlyToken = declarationKeyword;
            }
        } else if (p.functionKeyword(keywordValue) && !classMemberModifierLooksLikeName(p)) {
            functionDeclarationKeyword = p.advance()!;
            memberStartToken ??= functionDeclarationKeyword;
        }
    }

    let accessorKind: ClassMethodMember["accessorKind"] | undefined;
    let accessorKeywordToken: Token | undefined;
    let autoAccessor = false;
    const possibleAccessor = p.peek();
    if (
        possibleAccessor?.type === TokenType.IDENTIFIER &&
        (possibleAccessor.value === "get" || possibleAccessor.value === "set" || possibleAccessor.value === "accessor") &&
        (
            p.tokens.items[p.tokens.offset + 1]?.type === TokenType.IDENTIFIER ||
            (
                p.tokens.items[p.tokens.offset + 1]?.type === TokenType.SYMBOL &&
                ["[", "#"].includes(p.tokens.items[p.tokens.offset + 1]!.value)
            )
        )
    ) {
        accessorKeywordToken = p.advance()!;
        if (possibleAccessor.value === "accessor") autoAccessor = true;
        else accessorKind = possibleAccessor.value;
    }

    let isGeneratorMember = false;
    if (p.take("*")) {
        isGeneratorMember = true;
    }

    let computedMemberKey: Expr | undefined;
    let computedMemberCloseBracket: Token | undefined;
    let memberNameToken = p.advance();
    if (memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "[") {
        computedMemberKey = p.parseExpressionOrThrow();
        computedMemberCloseBracket = p.advance();
        if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
            p.fail("Expected ']' after computed class member name", p.tokenAt(computedMemberCloseBracket));
        }
        memberNameToken = undefined;
    }
    const privateMemberNameToken = memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "#"
        ? p.advance()
        : null;
    const effectiveMemberNameToken: Token | undefined =
        memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "#" && privateMemberNameToken?.type === TokenType.IDENTIFIER
            ? tokenWithValue(
                privateMemberNameToken,
                `#${privateMemberNameToken.value}`,
                memberNameToken.range.start,
                privateMemberNameToken.range.end
            )
            : memberNameToken;
    if (!computedMemberKey && effectiveMemberNameToken?.type !== TokenType.IDENTIFIER) {
        p.fail("Expected class member name", p.tokenAt(memberNameToken));
    }

    const overload = effectiveMemberNameToken && overloadedName(p, effectiveMemberNameToken);
    const resolvedMemberNameToken = overload?.name;
    const overloadedOperator = overload?.operator;
    const resolvedMemberName = computedMemberKey
        ? p.buildComputedMemberIdentifier(computedMemberKey, memberStartToken ?? firstToken, computedMemberCloseBracket!)
        : p.buildIdentifierFromToken(resolvedMemberNameToken!);

    let optional = false;
    let definiteAssignment = false;
    if (p.take("?")) {
        optional = true;
    } else if (p.take("!")) {
        definiteAssignment = true;
    }

    const methodTypeParameters = typeParameters(p);
    if ((methodTypeParameters.length > 0) || (p.is("("))) {
        if (definiteAssignment) {
            p.fail("Definite assignment assertions are only allowed on class fields", p.tokenAt(p.getLastReadToken()));
        }
        if (!(p.is("("))) {
            p.fail("Expected '(' after method type parameters", p.tokenAt(p.peek()));
        }
        p.advance();
        const parameters = p.parameters(resolvedMemberName.name === "constructor");

        const closeParen = p.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            p.fail("Expected ')' after method parameters", p.tokenAt(closeParen));
        }

        let returnType: Identifier | undefined;
        if (p.take(":")) {
            returnType = returnAnnotation(p);
        }

        if (
            p.peek()?.type !== TokenType.SYMBOL ||
            (p.peek()?.value !== "{" && p.peek()?.value !== "=>")
        ) {
            const signatureOnlyBody = p.attachNodeBounds(
                new BlockStatement([]),
                memberNameToken,
                p.getLastReadToken() ?? memberNameToken
            );

            const signatureOnlyMethod: ClassMethodMember = new ClassMethodMember(signatureOnlyBody, resolvedMemberName, parameters);
            if (computedMemberKey) {
                signatureOnlyMethod.computed = true;
                signatureOnlyMethod.computedKey = computedMemberKey;
            }
            if (overloadedOperator) {
                signatureOnlyMethod.operator = overloadedOperator;
            }
            if (functionDeclarationKeyword) {
                signatureOnlyMethod.declarationKind = functionDeclarationKeyword.value as FunctionDeclarationKind;
                p.attachNonEnumerableToken(signatureOnlyMethod, "declarationKeywordToken", functionDeclarationKeyword);
            }
            if (accessorKind) {
                p.attachNonEnumerableToken(signatureOnlyMethod, "accessorToken", accessorKeywordToken!);
                signatureOnlyMethod.accessorKind = accessorKind;
            }
            if (isAsyncMember) {
                signatureOnlyMethod.async = true;
            }
            if (isSyncMember) {
                signatureOnlyMethod.sync = true;
            }
            if (isGeneratorMember) {
                signatureOnlyMethod.generator = true;
            }
            applyClassMemberModifiers(signatureOnlyMethod, {
                override: isOverrideMember,
                accessModifier,
                readonly: isReadonlyMember,
                static: isStaticMember,
                abstract: isAbstractMember
            });
            if (readonlyToken) {
                p.attachNonEnumerableToken(signatureOnlyMethod, "readonlyToken", readonlyToken);
            }
            if (optional) {
                signatureOnlyMethod.optional = true;
            }
            if (!allowSignatureOnly && !isAbstractMember) {
                signatureOnlyMethod.missingBody = true;
            }
            if (methodTypeParameters.length > 0) {
                signatureOnlyMethod.typeParameters = methodTypeParameters;
            }
            p.attachNonEnumerableToken(signatureOnlyMethod, "parametersCloseParen", closeParen);
            if (returnType) {
                signatureOnlyMethod.returnType = returnType;
            }

            return [p.attachNodeBounds(signatureOnlyMethod, memberStartToken, p.getLastReadToken() ?? memberNameToken)];
        }

        const methodMember: ClassMethodMember = new ClassMethodMember(p.is("=>")
                ? p.parseExpressionBodyAsBlock()
                : p.block(), resolvedMemberName, parameters);
        if (computedMemberKey) {
            methodMember.computed = true;
            methodMember.computedKey = computedMemberKey;
        }
        if (overloadedOperator) {
            methodMember.operator = overloadedOperator;
        }
        if (functionDeclarationKeyword) {
            methodMember.declarationKind = functionDeclarationKeyword.value as FunctionDeclarationKind;
            p.attachNonEnumerableToken(methodMember, "declarationKeywordToken", functionDeclarationKeyword);
        }
        if (accessorKind) {
            p.attachNonEnumerableToken(methodMember, "accessorToken", accessorKeywordToken!);
            methodMember.accessorKind = accessorKind;
        }
        if (isAsyncMember) {
            methodMember.async = true;
        }
        if (isSyncMember) {
            methodMember.sync = true;
        }
        if (isGeneratorMember) {
            methodMember.generator = true;
        }
        applyClassMemberModifiers(methodMember, {
            override: isOverrideMember,
            accessModifier,
            readonly: isReadonlyMember,
            static: isStaticMember,
            abstract: isAbstractMember
        });
        if (readonlyToken) {
            p.attachNonEnumerableToken(methodMember, "readonlyToken", readonlyToken);
        }
        if (optional) {
            methodMember.optional = true;
        }
        if (methodTypeParameters.length > 0) {
            methodMember.typeParameters = methodTypeParameters;
        }
        p.attachNonEnumerableToken(methodMember, "parametersCloseParen", closeParen);
        if (returnType) {
            methodMember.returnType = returnType;
        }

        return [p.attachNodeBounds(methodMember, memberStartToken, p.getLastReadToken() ?? memberNameToken)];
    }

    if (accessorKind) {
        p.fail("Expected '(' after accessor name", p.tokenAt(p.peek()));
    }

    let annotation: Identifier | undefined;
    if (p.take(":")) {
        annotation = typeAnnotation(p);
    }

    if (p.is("=>")) {
        const getterMember: ClassMethodMember = new ClassMethodMember(p.parseExpressionBodyAsBlock(), resolvedMemberName, [], undefined, "get");
        applyClassMemberModifiers(getterMember, {
            override: isOverrideMember,
            accessModifier,
            readonly: isReadonlyMember,
            static: isStaticMember,
            abstract: isAbstractMember
        });
        if (annotation) {
            getterMember.returnType = annotation;
        }
        Object.defineProperty(getterMember, "getterShorthand", {
            value: true,
            enumerable: false,
            configurable: true,
            writable: true
        });

        return [p.attachNodeBounds(getterMember, memberStartToken, p.getLastReadToken() ?? memberNameToken)];
    }

    if (p.take("{")) { // consume `{`
        const compoundGetters: ClassMethodMember[] = [];
        const compoundSetters: ClassMethodMember[] = [];

        while (p.tokens.hasMore) {
            const peekToken = p.peek();
            if (peekToken?.type === TokenType.SYMBOL && peekToken.value === "}") break;
            if (peekToken?.type === TokenType.SYMBOL && peekToken.value === ";") {
                p.advance();
                continue;
            }

            const subKeyword = p.advance();
            if (subKeyword?.type !== TokenType.IDENTIFIER || (subKeyword.value !== "get" && subKeyword.value !== "set")) {
                p.fail("Expected 'get' or 'set' inside accessor block", p.tokenAt(subKeyword));
            }

            if (subKeyword.value === "get") {
                const getterBody = p.is("=>")
                    ? p.parseExpressionBodyAsBlock()
                    : p.block();
                const getterMember: ClassMethodMember = new ClassMethodMember(getterBody, resolvedMemberName, [], undefined, "get");
                if (annotation) {
                    getterMember.returnType = annotation;
                }
                applyClassMemberModifiers(getterMember, {
                    override: isOverrideMember, accessModifier,
                    readonly: isReadonlyMember, static: isStaticMember, abstract: isAbstractMember
                });
                p.attachNonEnumerableToken(getterMember, "accessorToken", subKeyword);
                compoundGetters.push(p.attachNodeBounds(getterMember, subKeyword, p.getLastReadToken() ?? subKeyword));
            } else {
                let setterParam: FunctionParameter;
                if (p.take("(")) {
                    const paramNameToken = p.advance();
                    if (paramNameToken?.type !== TokenType.IDENTIFIER) {
                        p.fail("Expected setter parameter name", p.tokenAt(paramNameToken));
                    }
                    let paramType: Identifier | undefined = annotation;
                    if (p.take(":")) {
                        paramType = typeAnnotation(p);
                    }
                    const closeParen = p.advance();
                    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                        p.fail("Expected ')' after setter parameter", p.tokenAt(closeParen));
                    }
                    const paramName = p.buildIdentifierFromToken(paramNameToken);
                    setterParam = p.attachNodeBounds(
                        new FunctionParameter(paramName),
                        paramNameToken, p.getLastReadToken() ?? paramNameToken
                    );
                    if (paramType) {
                        setterParam.typeAnnotation = paramType;
                    }
                } else {
                    const newValueIdent = p.attachNodeBounds(
                        new Identifier("newValue"),
                        subKeyword, subKeyword
                    );
                    setterParam = p.attachNodeBounds(
                        new FunctionParameter(newValueIdent),
                        subKeyword, subKeyword
                    );
                    if (annotation) {
                        setterParam.typeAnnotation = annotation;
                    }
                }
                const setterBody = p.block();
                const setterMember: ClassMethodMember = new ClassMethodMember(setterBody, resolvedMemberName, [setterParam], undefined, "set");
                applyClassMemberModifiers(setterMember, {
                    override: isOverrideMember, accessModifier,
                    readonly: isReadonlyMember, static: isStaticMember, abstract: isAbstractMember
                });
                p.attachNonEnumerableToken(setterMember, "accessorToken", subKeyword);
                compoundSetters.push(p.attachNodeBounds(setterMember, subKeyword, p.getLastReadToken() ?? subKeyword));
            }

            p.endStatement("block", p.getLastReadToken());
        }

        const closeBrace = p.advance();
        if (closeBrace?.type !== TokenType.SYMBOL || closeBrace.value !== "}") {
            p.fail("Expected '}' to close accessor block", p.tokenAt(p.peek()));
        }
        const compoundMembers = [...compoundGetters, ...compoundSetters];
        if (compoundMembers.length === 0) {
            p.fail("Accessor block must contain at least one 'get' or 'set'", p.tokenAt(closeBrace));
        }

        return compoundMembers;
    }

    let initializer: Expr | undefined;
    if (p.take("=")) {
        initializer = parseAssignment(p);
    }

    const fieldMember: ClassFieldMember = new ClassFieldMember(resolvedMemberName);
    if (autoAccessor) fieldMember.autoAccessor = true;
    applyClassMemberModifiers(fieldMember, {
        override: isOverrideMember,
        accessModifier,
        readonly: isReadonlyMember,
        static: isStaticMember,
        abstract: isAbstractMember
    });
    if (isDeclaredMember) {
        fieldMember.declared = true;
    }
    if (readonlyToken) {
        p.attachNonEnumerableToken(fieldMember, "readonlyToken", readonlyToken);
    }
    if (computedMemberKey) {
        fieldMember.computed = true;
        fieldMember.computedKey = computedMemberKey;
    }
    if (optional) {
        fieldMember.optional = true;
    }
    if (definiteAssignment) {
        fieldMember.definiteAssignment = true;
    }
    if (fieldDeclarationKind) {
        fieldMember.declarationKind = fieldDeclarationKind;
    }
    if (uncheckedInitialization) {
        fieldMember.uncheckedInitialization = true;
    }
    if (annotation) {
        fieldMember.typeAnnotation = annotation;
    }
    if (initializer) {
        fieldMember.initializer = initializer;
    }
    return [p.attachNodeBounds(fieldMember, memberStartToken, p.getLastReadToken() ?? memberNameToken)];
}

export function classMemberModifierLooksLikeName(p: Parser): boolean {
    const nextValue = p.peek(1)?.value;
    if (!nextValue) {
        return false;
    }

    return nextValue === "=" ||
        nextValue === "(" ||
        nextValue === "<" ||
        nextValue === ":" ||
        nextValue === "?" ||
        nextValue === "!" ||
        nextValue === ";";
}

function applyClassMemberModifiers(
    member: ClassMember,
    modifiers: {
        override: boolean;
        accessModifier?: ClassMember["accessModifier"];
        readonly: boolean;
        static: boolean;
        abstract: boolean;
    }
): void {
    if (modifiers.override) {
        member.override = true;
    }
    if (modifiers.accessModifier) {
        member.accessModifier = modifiers.accessModifier;
    }
    if (modifiers.readonly) {
        member.isReadonly = true;
    }
    if (modifiers.static) {
        member.isStatic = true;
    }
    if (modifiers.abstract) {
        member.abstract = true;
    }
}

export function primaryParameters(p: Parser): ClassPrimaryConstructorParameter[] {
    const parameters: ClassPrimaryConstructorParameter[] = [];
    if (p.is(")")) {
        return parameters;
    }

    while (p.tokens.hasMore) {
        if (p.is(")")) {
            break;
        }

        const annotations = annotationApplications(p);
        for (const annotation of annotations) {
            if (annotation.name.name !== "FFISize" && annotation.name.name !== "FFIOffset" && annotation.name.name !== "FFIAlign") {
                continue;
            }
            if (annotation.args.length !== 1 || !(annotation.args[0] instanceof IntLiteral)) {
                p.fail(`Expected a single integer argument in '@${annotation.name.name}'`, p.tokenAt(annotation.args[0]?.firstToken));
            }
        }

        const firstToken = p.peek();
        let parameterAccessModifier: ClassPrimaryConstructorParameter["accessModifier"] | undefined;
        let parameterReadonly = false;
        while (p.peek()?.type === TokenType.IDENTIFIER) {
            const modifier = p.peek()!.value;
            if (modifier === "public" || modifier === "private" || modifier === "protected") {
                p.advance();
                parameterAccessModifier = modifier;
                continue;
            }
            if (modifier === "readonly") {
                parameterReadonly = true;
                p.advance();
                continue;
            }
            break;
        }

        // In a primary parameter, "val" is a modifier only before a name.
        const token = p.peek();
        let kind: VariableDeclarationKind = "const";
        if (token?.type === TokenType.IDENTIFIER && p.peek(1)?.type === TokenType.IDENTIFIER &&
            (p.is("val") || p.canStartVariable(token.value))) {
            kind = p.advance()!.value as VariableDeclarationKind;
        }
        const name = p.identifier("Expected parameter name in class primary constructor");
        const annotation = p.take(":") ? typeAnnotation(p) : undefined;
        const value = p.take("=") ? parseAssignment(p) : undefined;
        const parameter = new ClassPrimaryConstructorParameter(
            kind, name, annotation, value, annotations.length ? annotations : undefined,
            parameterAccessModifier, parameterReadonly || undefined
        );
        parameters.push(p.attachNodeBounds(parameter, annotations[0]?.firstToken ?? firstToken, p.getLastReadToken() ?? firstToken));

        const separator = p.peek();
        if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
            p.advance();
            continue;
        }
        if (separator?.type === TokenType.SYMBOL && separator.value === ")") {
            break;
        }
        p.fail("Expected ',' or ')' in class primary constructor parameter list", p.tokenAt(separator));
    }

    return parameters;
}

function parseClassDelegateExpression(p: Parser): Expr {
    if (p.take("{")) {
        return parseObjectLiteral(p);
    }
    return parseAssignment(p);
}

export function classStatement(p: Parser, declared: boolean = false): ClassStatement {
    return classLike(p, { declared: declared }) as ClassStatement;
}
