import { hasLineBreakBetween, isEofToken, isLikelyStatementStart } from "../lexer/tokenHelpers";
import { type SourcePosition, SourceRange, Token, TokenType, type TokenizeLanguage } from "../lexer/tokenizer";
import { annotatedStatement, annotationApplications, annotationStatement } from "./annotations";
import {
    BlockStatement, ClassStatement, EmptyStatement, EnumStatement, ExportStatement,
    type Expr, ExprStatement, type FloatLiteral, ForStatement, type FunctionDeclarationKind,
    FunctionParameter, FunctionStatement, Identifier, IfStatement, type IntLiteral, InterfaceStatement,
    type MemberExpression, NamespaceStatement, type Node, NodeKind, type OverloadableOperator, Program,
    ReturnStatement, type Statement, StringLiteral, SwitchStatement, TryStatement,
    type VariableDeclarationKind, WhileStatement
} from "./ast";
import { binding } from "./bindingPatterns";
import { classStatement, parseDeclareClassStatement } from "./class";
import {
    forStatement, parseBreakStatement, parseContinueStatement, parseDebuggerStatement, parseDeferStatement,
    parseDoWhileStatement, parseIfStatement, parseLabeledStatement, parseThrowStatement,
    parseWhileStatement, parseWithStatement, returnExpression, switchStatement, tryStatement
} from "./control";
import { exportStatement, parseTypeScriptExportAssignmentStatement } from "./export";
import { parseAssignment, sequenceExpression, typeArgumentsFollowedBy } from "./expression";
import { importStatement, startsImportExpression } from "./import";
import { enumStatement, namespaceStatement, parseDeclareEnumStatement } from "./namespace";
import { overloadedName } from "./operator";
import { receiverTypeSuffix } from "./receiver";
import { interfaceStatement, parseDeclareInterfaceStatement, parseDeclareTypeAliasStatement, typeAlias } from "./typeDeclarations";
import { returnAnnotation, typeAnnotation, typeParameters } from "./types";
import { parseDeclareVariableStatement, variable } from "./variables";
import { ListReader } from "compiler/utils/ListReader";

const VARIABLE_DECLARATION_KEYWORDS: readonly VariableDeclarationKind[] = ["let", "var", "val", "const"];

const FUNCTION_DECLARATION_KEYWORDS: readonly FunctionDeclarationKind[] = ["fun", "fn", "func", "function"];

export const CHARACTER_LITERAL_LENGTH_ERROR = "Character literals must contain exactly one Unicode code point; remove # for strings";

export type ParseLanguage = TokenizeLanguage;

export interface ParserOptions {
    language?: ParseLanguage;
    /**
     * Enables embedded XML/JSX and, when true, disables the `<Type>expr`
     * angle-bracket cast. Only meaningful in TypeScript mode: VexaScript always
     * behaves as if `jsx` were on (one mode that supports embedding XML). In
     * TypeScript mode it defaults to off so the angle-bracket cast keeps working.
     */
    jsx?: boolean;
}

export interface ParseIssue {
    message: string;
    token?: Token;
}

type RecoveryHint = "block" | "switch" | "statement";

export function tokenWithValue(
    token: Token,
    value: string,
    start: SourcePosition = token.range.start,
    end: SourcePosition = token.range.end
): Token {
    return new Token(token.type, value, token.index, new SourceRange(start, end), token.leadingComments);
}

export interface ParseRecoveryMarker {
    token: Token;
    recoveryHint?: RecoveryHint;
}

export class ParseError extends Error {
    token: Token | undefined;
    recoveryHint: RecoveryHint | undefined;

    constructor(message: string, token?: Token, recoveryHint?: RecoveryHint) {
        super(message);
        this.name = "ParseError";
        this.token = token;
        this.recoveryHint = recoveryHint;
    }
}

// Speculative grammar branches can backtrack on a syntax mismatch only.
export function rethrowUnlessParseError(error: unknown): void {
    if (!(error instanceof ParseError)) throw error;
}

export class Parser {
    public errors: ParseIssue[] = [];
    public readonly language: ParseLanguage;
    /**
     * Effective JSX mode. VexaScript always supports embedding XML; TypeScript
     * opts in through `jsx`. When on, the `<Type>expr` cast is disabled.
     */
    public readonly jsx: boolean;
    private readonly recoveryMarkers: ParseRecoveryMarker[] = [];
    // A nested type can consume just part of a >> or >>> token.
    typeCloseRemainder: Token | undefined;
    matcherPatternDepth = 0;
    matcherBindingDepth = 0;
    subjectMatchArmBodyDepth = 0;
    arrayComprehensionBodyDepth = 0;
    arrayLiteralElementDepth = 0;
    inAssignmentPattern = false;
    pipeTopic: { used: boolean } | undefined;
    readonly jsxOpenTagNames: Array<string | null> = [];

    constructor(public tokens: ListReader<Token>, options: ParserOptions = {}) {
        this.language = options.language ?? "vexa";
        this.jsx = this.language !== "typescript" ? true : (options.jsx ?? false);
        for (const token of this.tokens.items) {
            if (token.type === TokenType.CHARACTER && [...token.value].length !== 1) {
                this.emitError(CHARACTER_LITERAL_LENGTH_ERROR, token);
            }
        }
    }

    parseExpression(): Expr | null {
        try {
            return this.parseExpressionOrThrow();
        } catch (error) {
            this.emitErrorFrom(error);
            return null;
        }
    }

    parseStatement(): Statement | null {
        try {
            return this.parseStatementOrThrow();
        } catch (error) {
            this.recoverFrom(error);
            return null;
        }
    }

    listStatement(body: Statement[], context: "file" | "block" | "switch"): void {
        const start = this.tokens.offset;
        const modifier = context === "file" ? this.filePrivateModifier() : undefined;
        const statement = this.parseStatement();
        if (!statement) return;
        if (modifier) {
            statement.filePrivate = true;
            statement.firstToken = modifier;
        }
        body.push(statement);
        try {
            this.endStatement(context, this.tokens.offset > start ? this.getLastReadToken() : undefined, statement);
        } catch (error) {
            this.recoverFrom(error);
        }
    }

    private filePrivateModifier(): Token | undefined {
        if (this.language !== "vexa" || !this.is("private") || hasLineBreakBetween(this.peek(), this.peek(1))) return;
        const start = this.tokens.offset;
        const modifier = this.advance();
        if (this.startsFunction() || this.startsModifiedFunction() || this.startsVariable() ||
            this.startsClass() || this.is("enum") || this.is("namespace") || this.is("module") ||
            this.isTypeAliasStatementStart() || this.is("interface")) return modifier;
        this.rewind(start);
        return undefined;
    }

    private recoverFrom(error: unknown): void {
        this.emitErrorFrom(error);
        if (error instanceof ParseError) this.recover(error.recoveryHint, error.token);
        else this.recover();
    }

    parseDetachedStatement(tokens: Token[]): Statement | null {
        return new Parser(new ListReader(tokens), { language: this.language, jsx: this.jsx }).parseStatement();
    }

    parseFile(): Program {
        const startToken = this.peek();
        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            if (isEofToken(this.peek())) {
                this.advance();
                break;
            }

            this.listStatement(body, "file");
        }

        const program = this.attachNodeBounds(
            new Program(body),
            startToken,
            this.getLastNonEofReadToken() ?? startToken
        );
        if (this.recoveryMarkers.length > 0) {
            Object.defineProperty(program, "__vexaRecoveryMarkers", {
                value: [...this.recoveryMarkers],
                enumerable: false,
                writable: true,
                configurable: true
            });
        }
        return program;
    }

    parseExpressionOrThrow(): Expr {
        return sequenceExpression(this);
    }

    parseStatementOrThrow(): Statement {
        const token = this.peek();
        if (token?.type === TokenType.SYMBOL && token.value === "@") {
            return annotatedStatement(this);
        }
        if (this.language === "typescript" && this.is("export") && this.is("=", 1)) {
            return parseTypeScriptExportAssignmentStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "export") {
            return exportStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && (token.value === "enum" || this.isConstEnumStart())) {
            return enumStatement(this);
        }
        if (this.is("annotation") && this.peek(1)?.type === TokenType.IDENTIFIER &&
            (this.language === "vexa" || !hasLineBreakBetween(token, this.peek(1)))) {
            return annotationStatement(this);
        }
        if (this.startsVariable()) {
            return variable(this);
        }
        if (this.is("import") && !startsImportExpression(this)) {
            return importStatement(this);
        }
        if (this.startsFunction() || this.startsModifiedFunction()) {
            return this.functionStatement();
        }
        if (this.isTypeAliasStatementStart()) {
            return typeAlias(this);
        }
        if (this.isDeclareFunctionStart()) {
            return this.parseDeclareFunctionStatement();
        }
        if (this.is("declare") && this.is("type", 1)) {
            return parseDeclareTypeAliasStatement(this);
        }
        if (this.is("declare") && (this.is("enum", 1) || this.isConstEnumStart(1))) {
            return parseDeclareEnumStatement(this);
        }
        if (this.isDeclareVariableStart()) {
            return parseDeclareVariableStatement(this);
        }
        if (this.is("declare") && this.startsClass(1)) {
            return parseDeclareClassStatement(this);
        }
        if (this.is("declare") && this.is("interface", 1)) {
            return parseDeclareInterfaceStatement(this);
        }
        if (this.is("declare") && (this.is("namespace", 1) || this.is("module", 1) || this.is("global", 1))) {
            return namespaceStatement(this, true);
        }
        if (token?.type === TokenType.IDENTIFIER && (token.value === "namespace" || token.value === "module")) {
            return namespaceStatement(this, false);
        }
        if (this.startsClass()) {
            return classStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "interface") {
            return interfaceStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "do") {
            return parseDoWhileStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "for") {
            return forStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "if") {
            return parseIfStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "switch") {
            return switchStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "while") {
            return parseWhileStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "with") {
            return parseWithStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "return") {
            return returnExpression(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "throw") {
            return parseThrowStatement(this);
        }
        if (this.language === "vexa" && token?.type === TokenType.IDENTIFIER && token.value === "defer" &&
            (this.peek(1)?.type === TokenType.IDENTIFIER || this.peek(1)?.value === "{")) {
            return parseDeferStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "continue") {
            return parseContinueStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "break") {
            return parseBreakStatement(this);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "debugger") {
            return parseDebuggerStatement(this);
        }
        if (token?.type === TokenType.SYMBOL && token.value === ";") {
            const semicolon = this.advance();
            return this.attachNodeBounds(new EmptyStatement(), semicolon, semicolon);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "try") {
            return tryStatement(this);
        }
        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            return this.block();
        }
        if (token?.type === TokenType.IDENTIFIER && this.is(":", 1)) {
            return parseLabeledStatement(this);
        }

        const expression = this.parseExpressionOrThrow();
        return this.attachNodeBounds(
            new ExprStatement(expression),
            expression.firstToken,
            expression.lastToken
        );
    }

    parseDelimitedList<T extends Node>(
        closingSymbol: string,
        parseItem: () => T,
        contextName: string
    ): T[] {
        const items: T[] = [];
        if (this.peek()?.type === TokenType.SYMBOL && this.peek()?.value === closingSymbol) {
            return items;
        }
        while (this.tokens.hasMore) {
            items.push(parseItem());
            const separator = this.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.advance();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === closingSymbol) {
                break;
            }
            this.fail(`Expected ',' or '${closingSymbol}' in ${contextName}`, this.tokenAt(separator));
        }
        return items;
    }

    parseFileOrThrow(): Program {
        const startToken = this.peek();
        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            if (isEofToken(this.peek())) {
                this.advance();
                break;
            }

            const statement = this.parseStatementOrThrow();
            body.push(statement);
            this.endStatement("file", this.getLastReadToken(), statement);
        }

        return this.attachNodeBounds(
            new Program(body),
            startToken,
            this.getLastNonEofReadToken() ?? startToken
        );
    }

    emitError(message: string, token: Token | undefined = this.peek()): void {
        if (token) {
            const issue: ParseIssue = { message: message, token: token };
            this.errors.push(issue);
            return;
        }
        const issue: ParseIssue = { message: message };
        this.errors.push(issue);
    }

    private recover(recoveryHint?: RecoveryHint, originToken?: Token): void {
        const startToken = originToken ?? this.peek();
        if (startToken && !isEofToken(startToken)) {
            const marker: ParseRecoveryMarker = { token: startToken };
            if (recoveryHint) {
                marker.recoveryHint = recoveryHint;
            }
            this.recoveryMarkers.push(marker);
        }
        const startLine = startToken?.range.start.line ?? -1;
        const allowSwitchCaseLabels = recoveryHint === "switch";
        const localStatementRecovery = recoveryHint === "statement";

        if (originToken?.type === TokenType.SYMBOL && (originToken.value === ";" || originToken.value === "}")) {
            return;
        }
        if (
            allowSwitchCaseLabels &&
            originToken?.type === TokenType.IDENTIFIER &&
            (originToken.value === "case" || originToken.value === "default")
        ) {
            return;
        }
        let parenDepth = 0;
        let bracketDepth = 0;
        let braceDepth = 0;

        while (this.tokens.hasMore) {
            const token = this.peek();
            if (isEofToken(token)) {
                return;
            }

            if (token?.type === TokenType.SYMBOL) {
                if (
                    localStatementRecovery &&
                    token.value === "}" &&
                    parenDepth === 0 &&
                    bracketDepth === 0 &&
                    braceDepth === 0
                ) {
                    return;
                }
                if (token.value === "(") {
                    parenDepth += 1;
                    this.advance();
                    continue;
                }
                if (token.value === "[") {
                    bracketDepth += 1;
                    this.advance();
                    continue;
                }
                if (token.value === "{") {
                    braceDepth += 1;
                    this.advance();
                    continue;
                }

                if (token.value === ")") {
                    if (parenDepth > 0) {
                        parenDepth -= 1;
                        this.advance();
                        continue;
                    }
                }
                if (token.value === "]") {
                    if (bracketDepth > 0) {
                        bracketDepth -= 1;
                        this.advance();
                        continue;
                    }
                }
                if (token.value === "}") {
                    if (braceDepth > 0) {
                        braceDepth -= 1;
                        this.advance();
                        continue;
                    }
                    return;
                }

                if (token.value === ";" && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                    this.advance();
                    return;
                }
            }

            if (
                localStatementRecovery &&
                startLine >= 0 &&
                token !== undefined &&
                token.range.start.line > startLine &&
                parenDepth === 0 &&
                bracketDepth === 0 &&
                braceDepth === 0 &&
                isLikelyStatementStart(token)
            ) {
                return;
            }
            if (
                allowSwitchCaseLabels &&
                parenDepth === 0 &&
                bracketDepth === 0 &&
                braceDepth === 0 &&
                token?.type === TokenType.IDENTIFIER &&
                (token.value === "case" || token.value === "default")
            ) {
                return;
            }
            if (
                startLine >= 0 &&
                token !== undefined &&
                token.range.start.line > startLine &&
                parenDepth === 0 &&
                bracketDepth === 0 &&
                braceDepth === 0 &&
                isLikelyStatementStart(token)
            ) {
                return;
            }
            this.advance();
        }
    }

    private emitErrorFrom(error: unknown): void {
        if (error instanceof ParseError) {
            this.emitError(error.message, error.token);
            return;
        }

        if (error instanceof Error) {
            this.emitError(error.message);
            return;
        }
        this.emitError(String(error));
    }

    attachNodeBounds<T extends Node>(node: T, firstToken?: Token, lastToken?: Token): T {
        const resolvedFirst = firstToken ?? this.getLastReadToken();
        const resolvedLast = lastToken ?? this.getLastReadToken() ?? resolvedFirst;
        if (resolvedFirst) this.attachNonEnumerableToken(node, "firstToken", resolvedFirst);
        if (resolvedLast) this.attachNonEnumerableToken(node, "lastToken", resolvedLast);
        return node;
    }

    attachNonEnumerableToken<T extends Node, K extends string>(node: T, property: K, token: Token): T {
        Object.defineProperty(node, property, {
            value: token,
            enumerable: false,
            writable: true,
            configurable: true
        });
        return node;
    }

    withNodeBounds<T extends Node>(startToken: Token | undefined, build: () => T): T {
        const node = build();
        return this.attachNodeBounds(node, startToken, this.getLastReadToken() ?? startToken);
    }

    buildIdentifierFromToken(token: Token): Identifier {
        return this.attachNodeBounds(
            new Identifier(token.value),
            token,
            token
        );
    }

    buildComputedMemberIdentifier(key: Expr, openBracket: Token | undefined, closeBracket: Token): Identifier {
        const displayName = this.computedMemberKeyText(key);
        return this.attachNodeBounds(
            new Identifier(`[${displayName}]`),
            openBracket ?? key.firstToken,
            closeBracket
        );
    }

    computedMemberKeyText(key: Expr): string {
        switch (key.kind) {
            case NodeKind.Identifier:
                return (key as Identifier).name;
            case NodeKind.StringLiteral:
                return JSON.stringify((key as StringLiteral).value);
            case NodeKind.IntLiteral:
                return String((key as IntLiteral).value);
            case NodeKind.FloatLiteral:
                return String((key as FloatLiteral).value);
            case NodeKind.MemberExpression: {
                const member = key as MemberExpression;
                if (
                    member.computed ||
                    !(member.object instanceof Identifier) ||
                    !(member.property instanceof Identifier)
                ) {
                    return "computed";
                }
                return `${this.computedMemberKeyText(member.object)}.${this.computedMemberKeyText(member.property)}`;
            }
            default:
                return "computed";
        }
    }

    tryParsePrivateIdentifierToken(): Token | null {
        const hash = this.peek();
        const name = this.peek(1);
        if (
            hash?.type === TokenType.SYMBOL &&
            hash.value === "#" &&
            name?.type === TokenType.IDENTIFIER
        ) {
            this.advance();
            this.advance();
            return tokenWithValue(name, `#${name.value}`, hash.range.start, name.range.end);
        }
        return null;
    }

    // Speculative productions always start on whole tokens.
    rewind(offset: number): void {
        this.tokens.offset = offset;
        this.typeCloseRemainder = undefined;
    }

    fail(message: string, token?: Token, recoveryHint?: RecoveryHint): never {
        throw new ParseError(message, token, recoveryHint);
    }

    canStartVariable(value: string): boolean {
        if (this.language === "typescript") {
            return value === "let" || value === "var" || value === "const";
        }
        return VARIABLE_DECLARATION_KEYWORDS.includes(value as VariableDeclarationKind);
    }

    startsVariable(): boolean {
        const token = this.peek();
        if (token?.type !== TokenType.IDENTIFIER || !this.canStartVariable(token.value)) return false;
        if (token.value !== "val") return true;
        const next = this.peek(1);
        return next?.type === TokenType.IDENTIFIER || next?.value === "{" ||
            (next?.value === "<" && !this.startsGenericCall()) ||
            (next?.value === "[" && next.range.start.offset > token.range.end.offset);
    }

    private startsFunction(): boolean {
        const token = this.peek();
        if (token?.type !== TokenType.IDENTIFIER || !this.functionKeyword(token.value)) return false;
        if (token.value === "function") return true;
        const next = this.peek(1);
        if (next?.value === "<") return !this.startsGenericCall();
        return next?.type === TokenType.IDENTIFIER || next?.value === "*";
    }

    private startsGenericCall(): boolean {
        const checkpoint = this.tokens.offset;
        this.advance();
        const invocation = typeArgumentsFollowedBy(this, "(");
        this.rewind(checkpoint);
        return invocation !== null;
    }

    functionKeyword(value: string): boolean {
        if (this.language === "typescript") {
            return value === "function";
        }
        return FUNCTION_DECLARATION_KEYWORDS.includes(value as FunctionDeclarationKind);
    }

    advance(): Token | undefined {
        const token = this.peek();
        this.typeCloseRemainder = undefined;
        this.tokens.skip();
        return token;
    }

    peek(offset: number = 0): Token | undefined {
        if (offset === 0 && this.typeCloseRemainder) return this.typeCloseRemainder;
        return this.tokens.items[this.tokens.offset + offset];
    }

    private isDeclareFunctionStart(): boolean {
        const keyword = this.peek(1);
        return this.is("declare") && keyword?.type === TokenType.IDENTIFIER && this.functionKeyword(keyword.value);
    }

    private isTypeAliasStatementStart(): boolean {
        return this.is("type") && this.peek(1)?.type === TokenType.IDENTIFIER;
    }

    private isDeclareVariableStart(): boolean {
        const keyword = this.peek(1);
        return this.is("declare") && keyword?.type === TokenType.IDENTIFIER && this.canStartVariable(keyword.value) &&
            !this.isConstEnumStart(1);
    }

    startsModifiedFunction(): boolean {
        const keyword = this.peek(1);
        return (this.is("async") || this.language === "vexa" && this.is("sync")) &&
            keyword?.type === TokenType.IDENTIFIER && this.functionKeyword(keyword.value);
    }

    isConstEnumStart(offset = 0): boolean {
        return this.is("const", offset) && this.is("enum", offset + 1);
    }

    startsClass(offset = 0): boolean {
        return this.is("class", offset) || this.is("abstract", offset) && this.is("class", offset + 1);
    }

    is(value: string, offset = 0): boolean {
        const token = this.peek(offset);
        return (token?.type === TokenType.IDENTIFIER || token?.type === TokenType.SYMBOL) && token.value === value;
    }

    take(value: string): boolean {
        if (!this.is(value)) return false;
        this.advance();
        return true;
    }

    expect(value: string, message: string): void {
        if (!this.take(value)) this.fail(message, this.tokenAt());
    }

    identifier(message: string): Identifier {
        const token = this.advance();
        if (token?.type !== TokenType.IDENTIFIER) this.fail(message, this.tokenAt(token));
        return this.buildIdentifierFromToken(token);
    }

    getLastReadToken(): Token | undefined {
        const remainder = this.typeCloseRemainder;
        if (remainder) {
            const token = this.tokens.peek()!;
            const end = remainder.range.start;
            return tokenWithValue(token, token.value.slice(0, end.offset - token.range.start.offset), token.range.start, end);
        }
        if (this.tokens.offset <= 0) {
            return undefined;
        }
        return this.tokens.items[this.tokens.offset - 1];
    }

    private getLastNonEofReadToken(): Token | undefined {
        for (let i = this.tokens.offset - 1; i >= 0; i -= 1) {
            const token = this.tokens.items[i];
            if (token?.type !== TokenType.END_OF_FILE) {
                return token;
            }
        }
        return undefined;
    }

    tokenAt(preferred?: Token): Token | undefined {
        return preferred ?? this.peek() ?? this.getLastReadToken();
    }

    private endsWithStatementBlock(statement: Statement | undefined): boolean {
        if (statement instanceof ExportStatement) return this.endsWithStatementBlock(statement.declaration);
        if (statement instanceof IfStatement) return this.endsWithStatementBlock(statement.elseBranch ?? statement.thenBranch);
        if (statement instanceof WhileStatement || statement instanceof ForStatement) return this.endsWithStatementBlock(statement.body);
        return statement instanceof BlockStatement || statement instanceof TryStatement || statement instanceof SwitchStatement ||
            statement instanceof FunctionStatement || statement instanceof ClassStatement || statement instanceof InterfaceStatement ||
            statement instanceof NamespaceStatement || statement instanceof EnumStatement;
    }

    endStatement(
        context: "file" | "block" | "switch",
        previousToken: Token | undefined,
        statement?: Statement
    ): void {
        if (!this.tokens.hasMore) {
            return;
        }

        const next = this.peek();
        if (context === "file" && isEofToken(next)) {
            this.advance();
            return;
        }

        if (next?.type === TokenType.SYMBOL && next.value === ";") {
            this.advance();
            return;
        }

        if (context !== "file" && this.is("}")) {
            return;
        }

        if (hasLineBreakBetween(previousToken, next)) {
            return;
        }

        if (context === "switch") {
            if (this.is("case") || this.is("default")) return;
            this.fail("Expected ';', newline, 'case', 'default', or '}' between switch statements", next, "switch");
        }

        if (
            previousToken?.type === TokenType.SYMBOL &&
            previousToken.value === "}" &&
            (isLikelyStatementStart(next) || this.endsWithStatementBlock(statement))
        ) {
            return;
        }

        const suffix = context === "block" ? "or '}'" : "or end of file";
        this.fail(`Expected ';', newline, ${suffix} between statements`, next, "statement");
    }

    functionStatement(): FunctionStatement {
        const firstKeyword = this.advance();
        let declarationKeyword = firstKeyword;
        let isAsyncFunction = false;
        let isSyncFunction = false;
        if (firstKeyword?.type === TokenType.IDENTIFIER && firstKeyword.value === "async") {
            isAsyncFunction = true;
            declarationKeyword = this.advance();
        } else if (firstKeyword?.type === TokenType.IDENTIFIER && firstKeyword.value === "sync") {
            isSyncFunction = true;
            declarationKeyword = this.advance();
        }
        if (
            declarationKeyword?.type !== TokenType.IDENTIFIER ||
            !FUNCTION_DECLARATION_KEYWORDS.includes(declarationKeyword.value as FunctionDeclarationKind)
        ) {
            this.fail("Expected function declaration statement", this.tokenAt(declarationKeyword));
        }

        let isGeneratorFunction = false;
        if (this.take("*")) {
            isGeneratorFunction = true;
        }

        // Leading type parameters introduce a generic extension declaration, e.g.
        // `fun <T> Array<T>.demo()`. They are merged with any type parameters that
        // appear after the method name.
        const leadingTypeParameters = typeParameters(this);

        const firstNameToken = this.advance();
        if (firstNameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected function name after declaration keyword", this.tokenAt(firstNameToken));
        }

        let receiverType: Identifier | undefined;
        let receiverTypeArguments: Identifier[] | undefined;
        let overloadedOperator: OverloadableOperator | undefined;
        let nameToken = firstNameToken;
        if (this.is("<")) {
            const parsedReceiverTypeArguments = typeArgumentsFollowedBy(this, ".");
            if (parsedReceiverTypeArguments) {
                receiverTypeArguments = parsedReceiverTypeArguments;
            }
        }
        if (this.is("[")) {
            const parsedReceiverType = receiverTypeSuffix(this, firstNameToken);
            if (parsedReceiverType) {
                receiverType = parsedReceiverType.receiverType;
                receiverTypeArguments = parsedReceiverType.receiverTypeArguments;
            }
        }
        if (this.take(".")) {
            receiverType ??= this.buildIdentifierFromToken(firstNameToken);
            const token = this.advance();
            if (token?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected extension method name after receiver type", this.tokenAt(token));
            }
            const overload = overloadedName(this, token);
            nameToken = overload.name;
            overloadedOperator = overload.operator;
        }

        const generics = [...leadingTypeParameters, ...typeParameters(this)];

        const openParen = this.advance();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after function name", this.tokenAt(openParen));
        }

        const parameters: FunctionParameter[] = [];
        parameters.push(...this.parameters());

        const closeParen = this.advance();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after function parameters", this.tokenAt(closeParen));
        }

        let returnType: Identifier | undefined;
        if (this.take(":")) {
            returnType = returnAnnotation(this);
        }

        let missingBody = false;
        let body: BlockStatement;
        if (this.is("{")) {
            body = this.block();
        } else if (this.is("=>")) {
            body = this.parseExpressionBodyAsBlock();
        } else {
            missingBody = true;
            body = this.attachNodeBounds(
                new BlockStatement([]),
                nameToken,
                this.getLastReadToken() ?? nameToken
            );
            const maybeSemicolon = this.peek();
            if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
                this.advance();
            }
        }

        const statement: FunctionStatement = new FunctionStatement(declarationKeyword.value as FunctionDeclarationKind, this.buildIdentifierFromToken(nameToken), parameters, body);
        this.attachNonEnumerableToken(statement, "declarationKeywordToken", declarationKeyword);
        if (receiverType) {
            statement.receiverType = receiverType;
        }
        if (receiverTypeArguments && receiverTypeArguments.length > 0) {
            statement.receiverTypeArguments = receiverTypeArguments;
        }
        if (overloadedOperator) {
            statement.operator = overloadedOperator;
        }
        if (isAsyncFunction) {
            statement.async = true;
        }
        if (isSyncFunction) {
            statement.sync = true;
        }
        if (isGeneratorFunction) {
            statement.generator = true;
        }
        if (missingBody) {
            statement.missingBody = true;
        }
        if (generics.length > 0) {
            statement.typeParameters = generics;
        }
        this.attachNonEnumerableToken(statement, "parametersCloseParen", closeParen);
        if (returnType) {
            statement.returnType = returnType;
        }

        return this.attachNodeBounds(statement, declarationKeyword, this.getLastReadToken() ?? declarationKeyword);
    }

    parseExpressionBodyAsBlock(): BlockStatement {
        const arrowToken = this.advance();
        if (arrowToken?.type !== TokenType.SYMBOL || arrowToken.value !== "=>") {
            this.fail("Expected '=>' before shorthand function body", this.tokenAt(arrowToken));
        }

        const expression = parseAssignment(this);
        const returnStatement = this.attachNodeBounds(
            new ReturnStatement(expression),
            expression.firstToken ?? arrowToken,
            expression.lastToken ?? this.getLastReadToken() ?? arrowToken
        );
        const block = this.attachNodeBounds(
            new BlockStatement([returnStatement]),
            arrowToken,
            expression.lastToken ?? this.getLastReadToken() ?? arrowToken
        );

        this.take(";");

        return block;
    }

    private parseDeclareFunctionStatement(): FunctionStatement {
        const declareKeyword = this.advance();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before function declaration", this.tokenAt(declareKeyword));
        }

        const statement = this.functionStatement();
        statement.declared = true;
        return this.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? this.getLastReadToken() ?? declareKeyword);
    }

    parameters(allowParameterProperties: boolean = false): FunctionParameter[] {
        const parameters: FunctionParameter[] = [];
        if (this.is(")")) {
            return parameters;
        }

        while (this.tokens.hasMore) {
            if (this.is(")")) {
                break;
            }
            const annotations = annotationApplications(this);
            let parameterAccessModifier: FunctionParameter["accessModifier"] | undefined;
            let parameterReadonly = false;
            let propertyModifierToken: Token | undefined;
            while (this.peek()?.type === TokenType.IDENTIFIER) {
                const modifier = this.peek()!.value;
                if (modifier === "public" || modifier === "private" || modifier === "protected") {
                    propertyModifierToken ??= this.peek();
                    this.advance();
                    parameterAccessModifier = modifier;
                    continue;
                }
                if (modifier === "readonly") {
                    propertyModifierToken ??= this.peek();
                    parameterReadonly = true;
                    this.advance();
                    continue;
                }
                break;
            }
            if (propertyModifierToken && !allowParameterProperties) {
                this.fail("Parameter properties are only allowed in constructors", this.tokenAt(propertyModifierToken));
            }

            let parameterRest = false;
            const maybeRestToken = this.peek();
            if (maybeRestToken?.type === TokenType.SYMBOL && maybeRestToken.value === "...") {
                this.advance();
                parameterRest = true;
            }

            const parameterNameToken = this.peek();
            const parameterName = binding(this);
            if (propertyModifierToken && !(parameterName instanceof Identifier)) {
                this.fail("A parameter property must use an identifier name", this.tokenAt(parameterNameToken));
            }

            let parameterOptional = false;
            if (this.is("?")) {
                if (parameterRest) {
                    this.fail("Rest parameter cannot be optional", this.tokenAt(this.peek()));
                }
                this.advance();
                parameterOptional = true;
            }

            let parameterTypeAnnotation: Identifier | undefined;
            if (this.take(":")) {
                parameterTypeAnnotation = typeAnnotation(this);
            }

            let parameterDefaultValue: Expr | undefined;
            if (this.take("=")) {
                parameterDefaultValue = parseAssignment(this);
            }

            const parameter: FunctionParameter = new FunctionParameter(parameterName);
            if (parameterAccessModifier) {
                parameter.accessModifier = parameterAccessModifier;
            }
            if (parameterReadonly) {
                parameter.isReadonly = true;
            }
            if (parameterName instanceof Identifier && parameterName.name === "this") {
                if (propertyModifierToken) {
                    this.fail("A this parameter cannot be a parameter property", this.tokenAt(propertyModifierToken));
                }
                if (parameters.length !== 0 || parameterRest || parameterOptional || parameterDefaultValue) {
                    this.fail("A this parameter must be the first non-rest parameter without optional/default syntax", this.tokenAt(parameterNameToken));
                }
                parameter.thisParameter = true;
            }
            if (parameterRest) {
                if (propertyModifierToken) {
                    this.fail("A parameter property cannot be a rest parameter", this.tokenAt(propertyModifierToken));
                }
                parameter.rest = true;
            }
            if (parameterOptional) {
                parameter.optional = true;
            }
            if (parameterTypeAnnotation) {
                parameter.typeAnnotation = parameterTypeAnnotation;
            }
            if (parameterDefaultValue) {
                parameter.defaultValue = parameterDefaultValue;
            }
            if (annotations.length) parameter.annotations = annotations;
            parameters.push(this.attachNodeBounds(parameter, annotations[0]?.firstToken ?? parameterNameToken, this.getLastReadToken() ?? parameterNameToken));

            const separator = this.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                if (parameterRest) {
                    this.fail("Rest parameter must be last", this.tokenAt(separator));
                }
                this.advance();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === ")") {
                break;
            }
            this.fail("Expected ',' or ')' in function parameter list", this.tokenAt(separator));
        }

        return parameters;
    }

    block(): BlockStatement {
        const openBrace = this.advance();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start block statement", this.tokenAt(openBrace));
        }

        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            const token = this.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close block statement", this.tokenAt(openBrace), "block");
            }

            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.advance();
                return this.attachNodeBounds(new BlockStatement(body), openBrace, this.getLastReadToken() ?? openBrace);
            }

            this.listStatement(body, "block");
        }

        this.fail("Expected '}' to close block statement", this.tokenAt(openBrace), "block");
    }
}

export function getProgramRecoveryMarkers(program: Program): ParseRecoveryMarker[] {
    const markers = program.__vexaRecoveryMarkers as ParseRecoveryMarker[] | undefined;
    if (!markers) {
        return [];
    }
    return [...markers];
}

export function parseExpression(r: ListReader<Token>, options: ParserOptions = {}): Expr {
    return new Parser(r, options).parseExpressionOrThrow();
}

export function parseStatement(r: ListReader<Token>, options: ParserOptions = {}): Statement {
    return new Parser(r, options).parseStatementOrThrow();
}

export function parseFile(r: ListReader<Token>, options: ParserOptions = {}): Program {
    return new Parser(r, options).parseFileOrThrow();
}

export function parseProgram(r: ListReader<Token>, options: ParserOptions = {}): Program {
    return parseFile(r, options);
}
