import { AnnotationApplication, AnnotationStatement, ArrayBindingPattern, ArrayHole, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BigIntLiteral, BinaryExpression, BindingElement, BindingHole, BindingName, BlockStatement, BooleanLiteral, BreakStatement, CallExpression, CatchClause, ChainExpression, CharacterLiteral, ClassDelegate, ClassExpression, ClassFieldMember, ClassMember, ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement, CommaExpression, ConditionalExpression, ContinueStatement, DebuggerStatement, DeferStatement, DoWhileStatement, EmptyStatement, EnumMember, EnumStatement, ExportSpecifier, ExportStatement, Expr, ExprStatement, FloatLiteral, ForStatement, FunctionDeclarationKind, FunctionExpression, FunctionParameter, FunctionStatement, Identifier, IfStatement, ImportSpecifier, ImportStatement, InterfaceMember, InterfaceMethodMember, InterfacePropertyMember, InterfaceStatement, IntLiteral, JsxAttribute, JsxAttributeLike, JsxChild, JsxElement, JsxExpressionContainer, JsxFragment, JsxSpreadAttribute, JsxText, LabeledStatement, LongLiteral, MatcherBindingPattern, MemberExpression, MissingExpression, NamedArgument, NamespaceStatement, NewExpression, Node, NodeKind, NonNullExpression, NullLiteral, ObjectBindingPattern, ObjectLiteral, ObjectLiteralProperty, ObjectProperty, ObjectSpreadProperty, OverloadableOperator, Program, PropertyReferenceExpression, RangeExpression, RegExpLiteral, ReturnStatement, SatisfiesExpression, SpreadExpression, Statement, StringLiteral, SwitchCase, SwitchStatement, ThrowStatement, TryStatement, TypeAliasStatement, TypeParameter, UnaryExpression, UndefinedLiteral, UpdateExpression, VarDeclarator, VariableDeclarationKind, VarStatement, WhileStatement, WithStatement } from "compiler/syntax/ast";
import { ListReader } from "compiler/utils/ListReader";
import { ArrayComprehension } from "compiler/syntax/ast";
import { containsIdentifier } from "compiler/syntax/traversal";
import { ClassInitBlock } from "compiler/syntax/ast";
import { SourcePosition, SourceRange, Token, TokenType, type TokenizeLanguage } from "../lexer/tokenizer";
import { hasLineBreakBetween, isClassMemberModifier, isEofToken, isLikelyStatementStart, typeTokenText } from "../lexer/tokenHelpers";


type BinaryOperator = BinaryExpression["operator"];
type AssignmentOperator = AssignmentExpression["operator"];
type BinaryAssoc = "left" | "right";
type InfixOperator = BinaryOperator | "..." | "..<";

const ASSIGNMENT_OPERATORS: readonly AssignmentOperator[] = ["=", "+=", "-=", "%=", "*=", "**=", "/=", "&=", "|=", "^=", "&&=", "||=", "??=", "<<=", ">>=", ">>>="];
const VARIABLE_DECLARATION_KEYWORDS: readonly VariableDeclarationKind[] = ["let", "var", "val", "const"];
const FUNCTION_DECLARATION_KEYWORDS: readonly FunctionDeclarationKind[] = ["fun", "fn", "func", "function"];
export const CHARACTER_LITERAL_LENGTH_ERROR = "Character literals must contain exactly one Unicode code point; remove # for strings";

const BINARY_OPERATOR_INFO: Record<InfixOperator, { precedence: number; assoc: BinaryAssoc }> = {
    // Below the binary loop. Each pipeline stage establishes its own lexical topic.
    "|>": { precedence: 0, assoc: "left" },
    "||": { precedence: 1, assoc: "left" },
    "??": { precedence: 1, assoc: "left" },
    "&&": { precedence: 2, assoc: "left" },
    "|": { precedence: 3, assoc: "left" },
    "^": { precedence: 4, assoc: "left" },
    "&": { precedence: 5, assoc: "left" },
    "==": { precedence: 6, assoc: "left" },
    "!=": { precedence: 6, assoc: "left" },
    "===": { precedence: 6, assoc: "left" },
    "!==": { precedence: 6, assoc: "left" },
    "<": { precedence: 7, assoc: "left" },
    ">": { precedence: 7, assoc: "left" },
    "<=": { precedence: 7, assoc: "left" },
    ">=": { precedence: 7, assoc: "left" },
    "<=>": { precedence: 7, assoc: "left" },
    "in": { precedence: 7, assoc: "left" },
    "instanceof": { precedence: 7, assoc: "left" },
    "is": { precedence: 7, assoc: "left" },
    "<<": { precedence: 8, assoc: "left" },
    ">>": { precedence: 8, assoc: "left" },
    ">>>": { precedence: 8, assoc: "left" },
    "...": { precedence: 9, assoc: "left" },
    "..<": { precedence: 9, assoc: "left" },
    "+": { precedence: 10, assoc: "left" },
    "-": { precedence: 10, assoc: "left" },
    "*": { precedence: 11, assoc: "left" },
    "/": { precedence: 11, assoc: "left" },
    "\\": { precedence: 11, assoc: "left" },
    "%": { precedence: 11, assoc: "left" },
    "**": { precedence: 12, assoc: "right" }
};

/**
 * Applies JSX whitespace normalization to raw element text: whitespace runs that
 * span a line break collapse, leading/trailing blank lines are removed, and the
 * surviving lines are joined with single spaces. Text without a line break keeps
 * its inner spacing intact (matching JSX/TSX semantics).
 */
export function normalizeJsxText(raw: string): string {
    const lines = raw.split(/\r\n|\n|\r/);
    const pieces: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        let line = lines[i] ?? "";
        if (i !== 0) {
            line = line.replace(/^[ \t]+/, "");
        }
        if (i !== lines.length - 1) {
            line = line.replace(/[ \t]+$/, "");
        }
        if (line.length > 0) {
            pieces.push(line);
        }
    }
    return pieces.join(" ");
}

function appendCompactTypeToken(text: string, token: Token): string {
    const tokenText = typeTokenText(token);
    const previous = text.at(-1) ?? "";
    const needsSpace = token.type === TokenType.IDENTIFIER && /[A-Za-z0-9_$>\])\u0080-\uffff]/.test(previous);
    return `${text}${needsSpace ? " " : ""}${tokenText}`;
}

function typeAngleDepthAfterSymbol(depth: number, symbol: string): number {
    if (symbol === "<") {
        return depth + 1;
    }
    if ([">", ">>", ">>>"].includes(symbol)) {
        return Math.max(0, depth - symbol.length);
    }
    return depth;
}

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

function tokenWithValue(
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

interface TokenCheckpoint {
    offset: number;
    mutatedTokens: Map<number, Token>;
}

interface ParsedOperatorOverload {
    operator: OverloadableOperator;
    endToken: Token;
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

export class Parser {
    public errors: ParseIssue[] = [];
    public readonly language: ParseLanguage;
    /**
     * Effective JSX mode. VexaScript always supports embedding XML; TypeScript
     * opts in through `jsx`. When on, the `<Type>expr` cast is disabled.
     */
    public readonly jsx: boolean;
    private readonly recoveryMarkers: ParseRecoveryMarker[] = [];
    private readonly tokenCheckpoints: TokenCheckpoint[] = [];
    private matcherPatternDepth = 0;
    private matcherBindingDepth = 0;
    private subjectMatchArmBodyDepth = 0;
    private arrayComprehensionBodyDepth = 0;
    private arrayLiteralElementDepth = 0;
    private inAssignmentPattern = false;
    private pipeTopic: { used: boolean } | undefined;
    private readonly jsxOpenTagNames: Array<string | null> = [];

    constructor(public tokens: ListReader<Token>, options: ParserOptions = {}) {
        this.language = options.language ?? "vexa";
        this.jsx = this.language !== "typescript" ? true : (options.jsx ?? false);
        for (const token of this.tokens.items) {
            if (token.type === TokenType.CHARACTER && [...token.value].length !== 1) {
                this.emitError(CHARACTER_LITERAL_LENGTH_ERROR, token);
            }
        }
    }

    private expressionFromQuotedToken(token: Token): StringLiteral | CharacterLiteral {
        if (
            token.type !== TokenType.CHARACTER ||
            [...token.value].length !== 1
        ) {
            return this.attachNodeBounds(new StringLiteral(token.value), token, token);
        }
        return this.attachNodeBounds(new CharacterLiteral(token.value.codePointAt(0) ?? 0), token, token);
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
            this.emitErrorFrom(error);
            if (error instanceof ParseError) {
                this.recover(error.recoveryHint, error.token);
            } else {
                this.recover();
            }
            return null;
        }
    }

    parseFile(): Program {
        const startToken = this.tokens.peek();
        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            if (isEofToken(this.tokens.peek())) {
                this.tokens.skip();
                break;
            }

            const statementStartOffset = this.tokens.offset;
            const statement = this.parseStatement();
            if (!statement) {
                continue;
            }
            body.push(statement);

            try {
                const previousToken =
                    this.tokens.offset > statementStartOffset
                        ? this.tokens.items[this.tokens.offset - 1]
                        : undefined;
                this.consumeStatementSeparator("file", previousToken, statement);
            } catch (error) {
                this.emitErrorFrom(error);
                if (error instanceof ParseError) {
                    this.recover(error.recoveryHint, error.token);
                } else {
                    this.recover();
                }
            }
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
        return this.parseCommaExpression();
    }

    parseStatementOrThrow(): Statement {
        const token = this.tokens.peek();
        if (token?.type === TokenType.SYMBOL && token.value === "@") {
            return this.parseAnnotatedStatement();
        }
        if (this.isTypeScriptExportAssignmentStart()) {
            return this.parseTypeScriptExportAssignmentStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "export") {
            return this.parseExportStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && (token.value === "enum" || this.isConstEnumStart())) {
            return this.parseEnumStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "annotation" && this.peekToken(1)?.type === TokenType.IDENTIFIER) {
            return this.parseAnnotationStatement();
        }
        if (this.startsVariableDeclaration()) {
            return this.parseVarStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "import") {
            return this.parseImportStatement();
        }
        if (this.startsFunctionDeclaration() || this.isAsyncFunctionDeclarationStart() || this.isSyncFunctionDeclarationStart()) {
            return this.parseFunctionStatement();
        }
        if (this.isTypeAliasStatementStart()) {
            return this.parseTypeAliasStatement();
        }
        if (this.isDeclareFunctionStart()) {
            return this.parseDeclareFunctionStatement();
        }
        if (this.isDeclareTypeAliasStart()) {
            return this.parseDeclareTypeAliasStatement();
        }
        if (this.isDeclareEnumStart()) {
            return this.parseDeclareEnumStatement();
        }
        if (this.isDeclareVariableStart()) {
            return this.parseDeclareVariableStatement();
        }
        if (this.isDeclareClassStart()) {
            return this.parseDeclareClassStatement();
        }
        if (this.isDeclareInterfaceStart()) {
            return this.parseDeclareInterfaceStatement();
        }
        if (this.isDeclareNamespaceStart()) {
            return this.parseNamespaceStatement(true);
        }
        if (token?.type === TokenType.IDENTIFIER && (token.value === "namespace" || token.value === "module")) {
            return this.parseNamespaceStatement(false);
        }
        if (token?.type === TokenType.IDENTIFIER && (token.value === "class" || this.isAbstractClassStart())) {
            return this.parseClassStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "interface") {
            return this.parseInterfaceStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "do") {
            return this.parseDoWhileStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "for") {
            return this.parseForStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "if") {
            return this.parseIfStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "switch") {
            return this.parseSwitchStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "while") {
            return this.parseWhileStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "with") {
            return this.parseWithStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "return") {
            return this.parseReturnStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "throw") {
            return this.parseThrowStatement();
        }
        if (this.language === "vexa" && token?.type === TokenType.IDENTIFIER && token.value === "defer" &&
            (this.peekToken(1)?.type === TokenType.IDENTIFIER || this.peekToken(1)?.value === "{")) {
            return this.parseDeferStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "continue") {
            return this.parseContinueStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "break") {
            return this.parseBreakStatement();
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "debugger") {
            return this.parseDebuggerStatement();
        }
        if (token?.type === TokenType.SYMBOL && token.value === ";") {
            const semicolon = this.tokens.read();
            return this.attachNodeBounds(new EmptyStatement(), semicolon, semicolon);
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "try") {
            return this.parseTryStatement();
        }
        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            return this.parseBlockStatement();
        }
        if (this.isLabeledStatementStart()) {
            return this.parseLabeledStatement();
        }

        const expression = this.parseExpressionOrThrow();
        return this.attachNodeBounds(
            new ExprStatement(expression),
            expression.firstToken,
            expression.lastToken
        );
    }

    private parseAnnotations(): AnnotationApplication[] {
        const annotations: AnnotationApplication[] = [];
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "@") annotations.push(this.parseAnnotationApplication());
        return annotations;
    }

    private parseAnnotatedStatement(defaultExport = false): Statement {
        const annotations = this.parseAnnotations();
        let statement: Statement;
        if (defaultExport && this.tokens.peek()?.value === "class" && !this.hasNamedDefaultClassDeclaration()) {
            const expression = this.parseExpressionOrThrow();
            statement = this.attachNodeBounds(new ExprStatement(expression), expression.firstToken, expression.lastToken);
        } else {
            statement = this.parseStatementOrThrow();
        }
        const declaration = statement instanceof ExportStatement ? statement.declaration : statement;
        const target = declaration instanceof ClassStatement && !declaration.declared
            ? declaration : declaration instanceof ExprStatement && declaration.expression instanceof ClassExpression
                ? declaration.expression : statement;
        target.annotations = [...annotations, ...(target.annotations ?? [])];
        for (const annotation of annotations) {
            if (!annotation.path && !annotation.expression) this.applyBuiltinAnnotation(target, annotation);
        }
        return this.attachNodeBounds(statement, annotations[0]?.firstToken, statement.lastToken);
    }

    private parseAnnotationApplication(): AnnotationApplication {
        const atToken = this.tokens.read();
        if (atToken?.type !== TokenType.SYMBOL || atToken.value !== "@") {
            this.fail("Expected '@'", this.tokenAt(atToken));
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
            const expression = this.parsePrimary();
            const location = this.attachNodeBounds(new Identifier(""), atToken, atToken);
            return this.attachNodeBounds(
                new AnnotationApplication(location, [], undefined, undefined, expression),
                atToken, this.getLastReadToken()
            );
        }
        const annotationName = this.tokens.read();
        if (annotationName?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected annotation name after '@'", this.tokenAt(annotationName));
        }
        const path: Identifier[] = [];
        while (this.tokens.peek()?.value === ".") {
            this.tokens.read();
            const part = this.tokens.read();
            if (part?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected decorator name after '.'", this.tokenAt(part));
            }
            path.push(this.buildIdentifierFromToken(part));
        }
        const typeArguments = this.tokens.peek()?.value === "<" ? this.tryParseInvocationTypeArguments() ?? undefined : undefined;
        const openParen = this.tokens.peek();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            return this.attachNodeBounds(
                new AnnotationApplication(this.buildIdentifierFromToken(annotationName), [], path.length ? path : undefined),
                atToken,
                path.at(-1)?.lastToken ?? annotationName
            );
        }
        this.tokens.read();
        const args = this.parseDelimitedList<Expr>(")", () => this.tryParseNamedArgument() ?? this.parseAssignment(), "annotation argument list");
        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail(`Expected ')' after '@${annotationName.value}' arguments`, this.tokenAt(closeParen));
        }
        return this.attachNodeBounds(
            new AnnotationApplication(this.buildIdentifierFromToken(annotationName), args, path.length ? path : undefined, typeArguments),
            atToken,
            closeParen
        );
    }

    private applyBuiltinAnnotation(statement: Statement, annotation: AnnotationApplication): void {
        const name = annotation.name.name;
        const ffiLayoutAnnotation = name === "FFIStruct" || name === "FFIAlign";
        if (name !== "JsName" && name !== "JsInline" && name !== "FFILibrary" && !ffiLayoutAnnotation) {
            return;
        }
        if (ffiLayoutAnnotation) {
            const layoutTarget = statement instanceof ExportStatement && statement.declaration
                ? statement.declaration
                : statement;
            if (!(layoutTarget instanceof ClassStatement)) {
                this.fail(`'@${name}' can only be applied to a class declaration`, this.tokenAt(annotation.name.firstToken));
            }
            if (annotation.args.length !== 1 || !(annotation.args[0] instanceof IntLiteral)) {
                this.fail(`Expected a single integer argument in '@${name}'`, this.tokenAt(annotation.args[0]?.firstToken));
            }
            if (layoutTarget !== statement) {
                layoutTarget.annotations = [...(layoutTarget.annotations ?? []), annotation];
            }
            return;
        }
        if (name === "FFILibrary") {
            const libraryTarget = statement instanceof ExportStatement && statement.declaration
                ? statement.declaration
                : statement;
            if (!(libraryTarget instanceof ClassStatement)) {
                this.fail("'@FFILibrary' can only be applied to a class declaration", this.tokenAt(annotation.name.firstToken));
            }
            if (annotation.args.length === 0 || annotation.args.some((candidate) => !(candidate instanceof StringLiteral))) {
                this.fail("Expected one or more string arguments in '@FFILibrary'", this.tokenAt(annotation.args[0]?.firstToken));
            }
            if (libraryTarget !== statement) {
                libraryTarget.annotations = [...(libraryTarget.annotations ?? []), annotation];
            }
            return;
        }
        const argument = annotation.args[0];
        if (annotation.args.length !== 1 || !(argument instanceof StringLiteral)) {
            this.fail(`Expected a single string argument in '@${name}'`, this.tokenAt(argument?.firstToken));
        }
        if (name === "JsInline") {
            if (!(statement instanceof FunctionStatement)) {
                this.fail("'@JsInline' can only be applied to a function declaration", this.tokenAt(annotation.name.firstToken));
            }
            (statement as FunctionStatement).jsInline = (argument as StringLiteral).value;
            return;
        }
        statement.jsName = (argument as StringLiteral).value;
    }

    private parseAnnotationStatement(): AnnotationStatement {
        const annotationKeyword = this.tokens.read();
        if (annotationKeyword?.type !== TokenType.IDENTIFIER || annotationKeyword.value !== "annotation") {
            this.fail("Expected annotation declaration statement", this.tokenAt(annotationKeyword));
        }
        const nameToken = this.tokens.read();
        if (nameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected annotation name after 'annotation'", this.tokenAt(nameToken));
        }
        const openParen = this.tokens.peek();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            const statement: AnnotationStatement = new AnnotationStatement(this.buildIdentifierFromToken(nameToken), []);
            return this.attachNodeBounds(statement, annotationKeyword, nameToken);
        }
        this.tokens.read();
        const parameters = this.parseAnnotationParameters();
        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after annotation parameters", this.tokenAt(closeParen));
        }
        const statement: AnnotationStatement = new AnnotationStatement(this.buildIdentifierFromToken(nameToken), parameters);
        this.attachNonEnumerableToken(statement, "parametersCloseParen", closeParen);
        return this.attachNodeBounds(statement, annotationKeyword, closeParen);
    }

    private parseDelimitedList<T extends Node>(
        closingSymbol: string,
        parseItem: () => T,
        contextName: string
    ): T[] {
        const items: T[] = [];
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === closingSymbol) {
            return items;
        }
        while (this.tokens.hasMore) {
            items.push(parseItem());
            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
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
        const startToken = this.tokens.peek();
        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            if (isEofToken(this.tokens.peek())) {
                this.tokens.skip();
                break;
            }

            const statement = this.parseStatementOrThrow();
            body.push(statement);
            this.consumeStatementSeparator("file", this.getLastReadToken(), statement);
        }

        return this.attachNodeBounds(
            new Program(body),
            startToken,
            this.getLastNonEofReadToken() ?? startToken
        );
    }

    emitError(message: string, token: Token | undefined = this.tokens.peek()): void {
        if (token) {
            const issue: ParseIssue = { message: message, token: token };
            this.errors.push(issue);
            return;
        }
        const issue: ParseIssue = { message: message };
        this.errors.push(issue);
    }

    recover(recoveryHint?: RecoveryHint, originToken?: Token): void {
        const startToken = originToken ?? this.tokens.peek();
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
            const token = this.tokens.peek();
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
                    this.tokens.skip();
                    continue;
                }
                if (token.value === "[") {
                    bracketDepth += 1;
                    this.tokens.skip();
                    continue;
                }
                if (token.value === "{") {
                    braceDepth += 1;
                    this.tokens.skip();
                    continue;
                }

                if (token.value === ")") {
                    if (parenDepth > 0) {
                        parenDepth -= 1;
                        this.tokens.skip();
                        continue;
                    }
                }
                if (token.value === "]") {
                    if (bracketDepth > 0) {
                        bracketDepth -= 1;
                        this.tokens.skip();
                        continue;
                    }
                }
                if (token.value === "}") {
                    if (braceDepth > 0) {
                        braceDepth -= 1;
                        this.tokens.skip();
                        continue;
                    }
                    return;
                }

                if (token.value === ";" && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                    this.tokens.skip();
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
            this.tokens.skip();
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

    private attachNodeBounds<T extends Node>(node: T, firstToken?: Token, lastToken?: Token): T {
        const resolvedFirst = firstToken ?? this.getLastReadToken();
        const resolvedLast = lastToken ?? this.getLastReadToken() ?? resolvedFirst;
        if (resolvedFirst) {
            Object.defineProperty(node, "firstToken", {
                value: resolvedFirst,
                enumerable: false,
                writable: true,
                configurable: true
            });
        }
        if (resolvedLast) {
            Object.defineProperty(node, "lastToken", {
                value: resolvedLast,
                enumerable: false,
                writable: true,
                configurable: true
            });
        }
        return node;
    }

    private attachNonEnumerableToken<T extends Node, K extends string>(node: T, property: K, token: Token): T {
        Object.defineProperty(node, property, {
            value: token,
            enumerable: false,
            writable: true,
            configurable: true
        });
        return node;
    }

    private withNodeBounds<T extends Node>(startToken: Token | undefined, build: () => T): T {
        const node = build();
        return this.attachNodeBounds(node, startToken, this.getLastReadToken() ?? startToken);
    }

    private buildIdentifierFromToken(token: Token): Identifier {
        return this.attachNodeBounds(
            new Identifier(token.value),
            token,
            token
        );
    }

    private buildComputedMemberIdentifier(key: Expr, openBracket: Token | undefined, closeBracket: Token): Identifier {
        const displayName = this.computedMemberKeyText(key);
        return this.attachNodeBounds(
            new Identifier(`[${displayName}]`),
            openBracket ?? key.firstToken,
            closeBracket
        );
    }

    private computedMemberKeyText(key: Expr): string {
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

    private tryParsePrivateIdentifierToken(): Token | null {
        const hash = this.tokens.peek();
        const name = this.peekToken(1);
        if (
            hash?.type === TokenType.SYMBOL &&
            hash.value === "#" &&
            name?.type === TokenType.IDENTIFIER
        ) {
            this.tokens.skip();
            this.tokens.skip();
            return tokenWithValue(name, `#${name.value}`, hash.range.start, name.range.end);
        }
        return null;
    }

    private parseTypeParameterList(): TypeParameter[] {
        const open = this.tokens.peek();
        if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
            return [];
        }
        this.tokens.skip();

        const parameters: TypeParameter[] = [];
        while (this.tokens.hasMore) {
            if (this.consumeGenericCloseAngle()) {
                break;
            }
            const firstToken = this.tokens.read();
            let token = firstToken;
            let isConst = false;
            while (
                token?.type === TokenType.IDENTIFIER &&
                ["const", "in", "out"].includes(token.value) &&
                this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                this.tokens.peek()?.value !== "extends"
            ) {
                isConst = isConst || token.value === "const";
                token = this.tokens.read();
            }
            if (token?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected type parameter name", this.tokenAt(token));
            }
            const parameter: TypeParameter = new TypeParameter(this.buildIdentifierFromToken(token));
            if (isConst) {
                parameter.isConst = true;
            }
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "extends") {
                this.tokens.skip();
                parameter.constraint = this.parseTypeAnnotationNode();
            }
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                this.tokens.skip();
                parameter.defaultType = this.parseTypeAnnotationNode();
            }
            parameters.push(this.attachNodeBounds(
                parameter,
                firstToken ?? token,
                parameter.defaultType?.lastToken ?? parameter.constraint?.lastToken ?? token
            ));

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                if (this.consumeGenericCloseAngle()) {
                    break;
                }
                continue;
            }
            if (this.consumeGenericCloseAngle()) {
                break;
            }
            this.fail("Expected ',' or '>' in type parameter list", this.tokenAt(separator));
        }

        return parameters;
    }

    private parseTypeAnnotationNode(): Identifier {
        const firstToken = this.tokens.peek();
        const typeName = this.parseConditionalTypeAnnotationText();
        const lastToken = this.getLastReadToken() ?? firstToken;
        if (!firstToken || !lastToken) {
            this.fail("Expected type identifier", this.tokenAt(firstToken));
        }
        return this.attachNodeBounds(
            new Identifier(typeName),
            firstToken,
            lastToken
        );
    }

    private parseReturnTypeAnnotationNode(): Identifier {
        const typeAnnotation = this.parseTypeAnnotationNode();
        if (
            this.tokens.peek()?.type === TokenType.SYMBOL &&
            this.tokens.peek()?.value === "?" &&
            this.peekToken(1)?.type === TokenType.SYMBOL &&
            (this.peekToken(1)?.value === "{" || this.peekToken(1)?.value === "=>")
        ) {
            const questionToken = this.tokens.read()!;
            typeAnnotation.name += "?";
            this.attachNodeBounds(typeAnnotation, typeAnnotation.firstToken, questionToken);
        }
        return typeAnnotation;
    }

    // Parses a class heritage type (the operand of `extends`/`implements`).
    // Unlike parseTypeAnnotationNode it stops before a following `extends`, so a
    // surplus `extends`/`implements` clause is not mis-parsed as a conditional
    // type (`A extends B ? ... : ...`).
    private parseHeritageTypeNode(): Identifier {
        const firstToken = this.tokens.peek();
        const typeName = this.parseUnionTypeAnnotationText();
        const lastToken = this.getLastReadToken() ?? firstToken;
        if (!firstToken || !lastToken) {
            this.fail("Expected type identifier", this.tokenAt(firstToken));
        }
        return this.attachNodeBounds(
            new Identifier(typeName),
            firstToken,
            lastToken
        );
    }

    private beginTokenCheckpoint(): TokenCheckpoint {
        const checkpoint: TokenCheckpoint = {
            offset: this.tokens.offset,
            mutatedTokens: new Map()
        };
        this.tokenCheckpoints.push(checkpoint);
        return checkpoint;
    }

    private restoreTokenCheckpoint(checkpoint: TokenCheckpoint): void {
        this.tokens.offset = checkpoint.offset;
        for (const [index, token] of checkpoint.mutatedTokens) {
            this.tokens.items[index] = token;
        }
        if (this.tokenCheckpoints[this.tokenCheckpoints.length - 1] === checkpoint) {
            this.tokenCheckpoints.pop();
        }
    }

    private commitTokenCheckpoint(checkpoint: TokenCheckpoint): void {
        if (this.tokenCheckpoints[this.tokenCheckpoints.length - 1] === checkpoint) {
            this.tokenCheckpoints.pop();
        }
    }

    private recordTokenMutation(index: number): void {
        const token = this.tokens.items[index];
        if (!token) {
            return;
        }
        for (const checkpoint of this.tokenCheckpoints) {
            if (!checkpoint.mutatedTokens.has(index)) {
                checkpoint.mutatedTokens.set(index, token);
            }
        }
    }

    private consumeGenericCloseAngle(): boolean {
        const token = this.tokens.peek();
        if (token?.type !== TokenType.SYMBOL || ![">", ">>", ">>>"].includes(token.value)) {
            return false;
        }

        if (token.value === ">") {
            this.tokens.skip();
            return true;
        }

        this.recordTokenMutation(this.tokens.offset);
        const start = new SourcePosition(
            token.range.start.offset + 1,
            token.range.start.line,
            token.range.start.column + 1
        );
        this.tokens.items[this.tokens.offset] = tokenWithValue(token, token.value.slice(1), start);
        return true;
    }

    private parseConditionalTypeAnnotationText(): string {
        const checkType = this.parseUnionTypeAnnotationText();
        const isKeyword = this.tokens.peek();
        if (isKeyword?.type === TokenType.IDENTIFIER && isKeyword.value === "is") {
            this.tokens.skip();
            return `${checkType} is ${this.parseUnionTypeAnnotationText()}`;
        }
        const extendsKeyword = this.tokens.peek();
        if (extendsKeyword?.type !== TokenType.IDENTIFIER || extendsKeyword.value !== "extends") {
            return checkType;
        }

        this.tokens.skip();
        const constraintType = this.parseUnionTypeAnnotationText();
        const question = this.tokens.read();
        if (question?.type !== TokenType.SYMBOL || question.value !== "?") {
            this.fail("Expected '?' in conditional type annotation", this.tokenAt(question));
        }
        const trueType = this.parseConditionalTypeAnnotationText();
        const colon = this.tokens.read();
        if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
            this.fail("Expected ':' in conditional type annotation", this.tokenAt(colon));
        }
        const falseType = this.parseConditionalTypeAnnotationText();
        return `${checkType} extends ${constraintType} ? ${trueType} : ${falseType}`;
    }

    private parseUnionTypeAnnotationText(): string {
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "|") {
            this.tokens.skip();
        }
        let typeName = this.parseIntersectionTypeAnnotationText();
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "|") {
            this.tokens.skip();
            typeName += ` | ${this.parseIntersectionTypeAnnotationText()}`;
        }
        return typeName;
    }

    private parseIntersectionTypeAnnotationText(): string {
        let typeName = this.parsePrimaryTypeAnnotationText();
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "&") {
            this.tokens.skip();
            typeName += ` & ${this.parsePrimaryTypeAnnotationText()}`;
        }
        return typeName;
    }

    private parsePrimaryTypeAnnotationText(): string {
        const start = this.tokens.peek();

        const templateLiteralType = this.tryParseTemplateLiteralTypeText();
        if (templateLiteralType) {
            return `${templateLiteralType}${this.parseTypeAnnotationSuffixText()}`;
        }

        if (start?.type === TokenType.SYMBOL && start.value === "<") {
            const typeParameters = this.readAngleBracketTypeText();
            const openParen = this.tokens.read();
            if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                this.fail("Expected '(' after generic function type parameters", this.tokenAt(openParen));
            }
            const parameterText = this.readParenthesizedTypeText(openParen);
            const arrow = this.tokens.read();
            if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "=>" && arrow.value !== "->")) {
                this.fail("Expected '=>' or '->' in function type annotation", this.tokenAt(arrow));
            }
            const returnType = this.parseConditionalTypeAnnotationText();
            return `<${typeParameters}>(${parameterText}) => ${returnType}`;
        }

        if (start?.type === TokenType.SYMBOL && start.value === "(") {
            const openParen = this.tokens.read()!;
            if (this.isFunctionTypeAnnotationStart()) {
                const parameterText = this.readParenthesizedTypeText(openParen);
                const arrow = this.tokens.read();
                if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "=>" && arrow.value !== "->")) {
                    this.fail("Expected '=>' or '->' in function type annotation", this.tokenAt(arrow));
                }
                const returnType = this.parseConditionalTypeAnnotationText();
                return `(${parameterText}) => ${returnType}`;
            }

            const innerType = this.parseConditionalTypeAnnotationText();
            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' to close type annotation", this.tokenAt(closeParen));
            }
            return `(${innerType})${this.parseTypeAnnotationSuffixText()}`;
        }

        if (start?.type === TokenType.SYMBOL && start.value === "[") {
            this.tokens.skip();
            const elements: string[] = [];
            while (this.tokens.hasMore) {
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "]") {
                    this.tokens.skip();
                    break;
                }
                let elementPrefix = "";
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "...") {
                    this.tokens.skip();
                    elementPrefix = "...";
                }
                let elementType = `${elementPrefix}${this.parseConditionalTypeAnnotationText()}`;
                const optionalLabel = this.tokens.peek();
                if (optionalLabel?.type === TokenType.SYMBOL && optionalLabel.value === "?") {
                    const afterQuestion = this.tokens.items[this.tokens.offset + 1];
                    if (afterQuestion?.type === TokenType.SYMBOL && afterQuestion.value === ":") {
                        this.tokens.skip();
                        this.tokens.skip();
                        elementType += `?: ${this.parseConditionalTypeAnnotationText()}`;
                    } else if (
                        afterQuestion?.type === TokenType.SYMBOL &&
                        (afterQuestion.value === "," || afterQuestion.value === "]")
                    ) {
                        this.tokens.skip();
                        elementType += "?";
                    }
                } else if (optionalLabel?.type === TokenType.SYMBOL && optionalLabel.value === ":") {
                    this.tokens.skip();
                    elementType += `: ${this.parseConditionalTypeAnnotationText()}`;
                }
                elements.push(elementType);
                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
                    continue;
                }
                if (separator?.type === TokenType.SYMBOL && separator.value === "]") {
                    this.tokens.skip();
                    break;
                }
                this.fail("Expected ',' or ']' in tuple type annotation", this.tokenAt(separator));
            }
            return `[${elements.join(", ")}]${this.parseTypeAnnotationSuffixText()}`;
        }

        if (start?.type === TokenType.SYMBOL && start.value === "{") {
            this.tokens.skip();
            const properties: string[] = [];
            while (this.tokens.hasMore) {
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "}") {
                    this.tokens.skip();
                    break;
                }

                if (this.isMappedTypeMemberStart()) {
                    properties.push(this.parseMappedTypeMemberText());
                    const separator = this.tokens.peek();
                    if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                        this.tokens.skip();
                        continue;
                    }
                    if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                        this.tokens.skip();
                        break;
                    }
                    this.fail("Expected ',', ';', or '}' after mapped type member", this.tokenAt(separator));
                }

                if (this.isOpaqueTypeLiteralMemberStart()) {
                    properties.push(this.parseOpaqueTypeLiteralMemberText());
                    const separator = this.tokens.peek();
                    if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                        this.tokens.skip();
                        continue;
                    }
                    if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                        this.tokens.skip();
                        break;
                    }
                    this.fail("Expected ',', ';', or '}' in type literal", this.tokenAt(separator));
                }

                let readonlyText = "";
                if (
                    this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                    this.tokens.peek()?.value === "readonly" &&
                    this.peekToken(1) &&
                    [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(this.peekToken(1)!.type)
                ) {
                    readonlyText = `${this.tokens.read()!.value} `;
                }

                const member = this.tokens.peek();
                const anonymous = member?.type === TokenType.SYMBOL && (member.value === "(" || member.value === "<");
                if (anonymous || this.isTypeLiteralMethodSignatureStart()) {
                    properties.push(`${readonlyText}${this.parseTypeLiteralMethodSignatureText(anonymous)}`);
                    const separator = this.tokens.peek();
                    if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                        this.tokens.skip();
                        continue;
                    }
                    if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                        this.tokens.skip();
                        break;
                    }
                    if (hasLineBreakBetween(this.getLastReadToken(), separator)) continue;
                    this.fail("Expected ',', ';', or '}' in type literal", this.tokenAt(separator));
                }

                const propertyName = this.tokens.read();
                if (!propertyName || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(propertyName.type)) {
                    this.fail("Expected property name in type literal", this.tokenAt(propertyName));
                }

                let nameText = `${readonlyText}${typeTokenText(propertyName)}`;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
                    this.tokens.skip();
                    nameText += "?";
                }

                const colon = this.tokens.read();
                if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                    this.fail("Expected ':' after type literal property name", this.tokenAt(colon));
                }

                properties.push(`${nameText}: ${this.parseConditionalTypeAnnotationText()}`);
                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                    this.tokens.skip();
                    continue;
                }
                if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                    this.tokens.skip();
                    break;
                }
                if (hasLineBreakBetween(this.getLastReadToken(), separator)) continue;
                this.fail("Expected ',', ';', or '}' in type literal", this.tokenAt(separator));
            }
            return `{ ${properties.join(", ")} }${this.parseTypeAnnotationSuffixText()}`;
        }

        if (start?.type === TokenType.IDENTIFIER && start.value === "infer") {
            this.tokens.skip();
            let inferredType = `infer ${this.parsePrimaryTypeAnnotationText()}`;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "extends") {
                this.tokens.skip();
                inferredType += ` extends ${this.parseUnionTypeAnnotationText()}`;
            }
            return inferredType;
        }

        if (start?.type === TokenType.IDENTIFIER && (start.value === "keyof" || start.value === "typeof")) {
            this.tokens.skip();
            const operand = start.value === "typeof"
                ? this.parseTypeQueryOperandText()
                : this.parsePrimaryTypeAnnotationText();
            return `${start.value} ${operand}${this.parseTypeAnnotationSuffixText()}`;
        }

        if (start?.type === TokenType.IDENTIFIER && start.value === "import") {
            this.tokens.skip();
            const openParen = this.tokens.read();
            if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                this.fail("Expected '(' after 'import' in type annotation", this.tokenAt(openParen));
            }
            const importPath = this.tokens.read();
            if (importPath?.type !== TokenType.STRING) {
                this.fail("Expected string literal inside import() type annotation", this.tokenAt(importPath));
            }
            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after import() type annotation", this.tokenAt(closeParen));
            }
            let typeName = `import("${importPath.value}")`;
            while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "." && this.peekToken(1)?.type === TokenType.IDENTIFIER) {
                this.tokens.skip();
                typeName += `.${this.tokens.read()!.value}`;
            }
            if (this.hasTypeSuffix("<")) {
                const argumentsText = this.parseTypeArgumentListText();
                typeName += `<${argumentsText.join(", ")}>`;
            }
            typeName += this.parseTypeAnnotationSuffixText();
            return typeName;
        }

        if (start?.type === TokenType.IDENTIFIER && start.value === "unique") {
            this.tokens.skip();
            return `unique ${this.parsePrimaryTypeAnnotationText()}`;
        }

        if (start?.type === TokenType.IDENTIFIER && start.value === "readonly") {
            this.tokens.skip();
            return `readonly ${this.parsePrimaryTypeAnnotationText()}`;
        }

        if (start?.type === TokenType.IDENTIFIER && start.value === "asserts") {
            this.tokens.skip();
            const assertedTarget = this.parsePrimaryTypeAnnotationText();
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "is") {
                this.tokens.skip();
                return `asserts ${assertedTarget} is ${this.parseConditionalTypeAnnotationText()}`;
            }
            return `asserts ${assertedTarget}`;
        }

        if (start?.type === TokenType.IDENTIFIER && (start.value === "abstract" || start.value === "new")) {
            let prefix = "";
            if (start.value === "abstract") {
                this.tokens.skip();
                prefix = "abstract ";
                const newToken = this.tokens.read();
                if (newToken?.type !== TokenType.IDENTIFIER || newToken.value !== "new") {
                    this.fail("Expected 'new' after 'abstract' in construct signature", this.tokenAt(newToken));
                }
            } else {
                this.tokens.skip();
            }
            let typeParameters = "";
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "<") {
                typeParameters = `<${this.readAngleBracketTypeText()}>`;
            }
            const openParen = this.tokens.read();
            if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                this.fail("Expected '(' after construct signature", this.tokenAt(openParen));
            }
            const parameterText = this.readParenthesizedTypeText(openParen);
            const arrow = this.tokens.read();
            if (arrow?.type !== TokenType.SYMBOL || arrow.value !== "=>") {
                this.fail("Expected '=>' in construct signature", this.tokenAt(arrow));
            }
            const returnType = this.parseConditionalTypeAnnotationText();
            return `${prefix}new${typeParameters} (${parameterText}) => ${returnType}`;
        }

        if (start?.type === TokenType.SYMBOL && start.value === "-") {
            this.tokens.skip();
            const literalToken = this.tokens.read();
            if (!literalToken || literalToken.type !== TokenType.NUMBER) {
                this.fail("Expected numeric literal after '-'", this.tokenAt(literalToken));
            }
            return `-${literalToken.value}${this.parseTypeAnnotationSuffixText()}`;
        }

        const token = this.tokens.read();
        if (!token || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(token.type)) {
            this.fail("Expected type identifier", this.tokenAt(token));
        }

        let typeName = typeTokenText(token);
        while (
            token.type === TokenType.IDENTIFIER &&
            this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "." &&
            this.peekToken(1)?.type === TokenType.IDENTIFIER
        ) {
            this.tokens.skip();
            typeName += `.${this.tokens.read()!.value}`;
        }
        if (token.type === TokenType.IDENTIFIER && this.hasTypeSuffix("<")) {
            const argumentsText = this.parseTypeArgumentListText();
            typeName += `<${argumentsText.join(", ")}>`;
        }

        if (
            token.type === TokenType.IDENTIFIER &&
            this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "." &&
            this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "("
        ) {
            this.tokens.skip();
            const openParen = this.tokens.read()!;
            const parameterText = this.readParenthesizedTypeText(openParen);
            const arrow = this.tokens.read();
            if (arrow?.type !== TokenType.SYMBOL || (arrow.value !== "->" && arrow.value !== "=>")) {
                this.fail("Expected '->' in receiver function type annotation", this.tokenAt(arrow));
            }
            const returnType = this.parseConditionalTypeAnnotationText();
            return `${typeName}.(${parameterText}) => ${returnType}`;
        }

        typeName += this.parseTypeAnnotationSuffixText();
        return typeName;
    }

    private tryParseTemplateLiteralTypeText(): string | null {
        const checkpoint = this.beginTokenCheckpoint();
        const first = this.tokens.peek();
        if (first?.type !== TokenType.STRING) {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        const firstPlus = this.peekToken(1);
        const firstInterpolationStart = this.peekToken(2);
        if (firstPlus?.type !== TokenType.SYMBOL || firstPlus.value !== "+" || !firstInterpolationStart) {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        let text = `\`${first.value}`;
        this.tokens.skip();
        let sawTemplateSegment = false;

        while (this.tokens.hasMore) {
            const plus = this.tokens.peek();
            if (plus?.type !== TokenType.SYMBOL || plus.value !== "+") {
                break;
            }
            this.tokens.skip();

            const next = this.tokens.peek();
            if (next?.type === TokenType.SYMBOL && next.value === "(") {
                this.tokens.skip();
                text += "${";
                text += this.parseConditionalTypeAnnotationText();
                const closeParen = this.tokens.read();
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    this.restoreTokenCheckpoint(checkpoint);
                    return null;
                }
                text += "}";
                sawTemplateSegment = true;
                continue;
            }

            if (next?.type === TokenType.STRING) {
                text += next.value;
                this.tokens.skip();
                sawTemplateSegment = true;
                continue;
            }

            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        if (!sawTemplateSegment) {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        text += "`";
        this.commitTokenCheckpoint(checkpoint);
        return text;
    }

    private isMappedTypeMemberStart(): boolean {
        const first = this.peekToken(0);
        if (first?.type === TokenType.SYMBOL && first.value === "[") {
            const second = this.peekToken(1);
            const third = this.peekToken(2);
            return second?.type === TokenType.IDENTIFIER && third?.type === TokenType.IDENTIFIER && third.value === "in";
        }
        if (first?.type === TokenType.IDENTIFIER && first.value === "readonly") {
            return this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "[";
        }
        return (
            first?.type === TokenType.SYMBOL &&
            (first.value === "+" || first.value === "-") &&
            this.peekToken(1)?.type === TokenType.IDENTIFIER &&
            this.peekToken(1)?.value === "readonly" &&
            this.peekToken(2)?.type === TokenType.SYMBOL &&
            this.peekToken(2)?.value === "["
        );
    }

    private parseMappedTypeMemberText(): string {
        let readonlyModifier = "";
        const first = this.tokens.peek();
        if (first?.type === TokenType.SYMBOL && (first.value === "+" || first.value === "-")) {
            readonlyModifier = this.tokens.read()!.value;
        }
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "readonly") {
            this.tokens.skip();
            readonlyModifier += "readonly ";
        }

        const openBracket = this.tokens.read();
        const parameter = this.tokens.read();
        if (parameter?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected type parameter name in mapped type", this.tokenAt(parameter ?? openBracket));
        }
        const inKeyword = this.tokens.read();
        if (inKeyword?.type !== TokenType.IDENTIFIER || inKeyword.value !== "in") {
            this.fail("Expected 'in' in mapped type", this.tokenAt(inKeyword));
        }
        const keyType = this.parseConditionalTypeAnnotationText();
        let remappedKey = "";
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "as") {
            this.tokens.skip();
            remappedKey = ` as ${this.parseConditionalTypeAnnotationText()}`;
        }
        const closeBracket = this.tokens.read();
        if (closeBracket?.type !== TokenType.SYMBOL || closeBracket.value !== "]") {
            this.fail("Expected ']' after mapped type key", this.tokenAt(closeBracket));
        }
        let optionalModifier = "";
        if (this.tokens.peek()?.type === TokenType.SYMBOL && (this.tokens.peek()?.value === "+" || this.tokens.peek()?.value === "-")) {
            optionalModifier = this.tokens.read()!.value;
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
            this.tokens.skip();
            optionalModifier += "?";
        } else if (optionalModifier !== "") {
            this.fail("Expected '?' after mapped type optional modifier", this.tokenAt(this.tokens.peek()));
        }
        const colon = this.tokens.read();
        if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
            this.fail("Expected ':' after mapped type key", this.tokenAt(colon));
        }
        const valueType = this.parseConditionalTypeAnnotationText();
        return `${readonlyModifier}[${parameter.value} in ${keyType}${remappedKey}]${optionalModifier}: ${valueType}`;
    }

    // On the next line, <T>(...) and [key: string] can start new interface members.
    private hasTypeSuffix(symbol: "<" | "["): boolean {
        const token = this.tokens.peek();
        return token?.type === TokenType.SYMBOL && token.value === symbol && !hasLineBreakBetween(this.getLastReadToken(), token);
    }

    private parseTypeAnnotationSuffixText(): string {
        let suffix = "";
        while (this.hasTypeSuffix("[")) {
            this.tokens.skip();
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "]") {
                this.tokens.skip();
                suffix += "[]";
                continue;
            }

            const indexType = this.parseConditionalTypeAnnotationText();
            const close = this.tokens.read();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                this.fail("Expected ']' to close indexed access type", this.tokenAt(close));
            }
            suffix += `[${indexType}]`;
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
            const questionToken = this.tokens.peek()!;
            const nextToken = this.peekToken(1);
            const previousToken = this.getLastReadToken();
            const optionalBeforeArray =
                nextToken?.type === TokenType.SYMBOL &&
                nextToken.value === "[" &&
                previousToken?.range.end.offset === questionToken.range.start.offset;
            const canEndOptionalType =
                !nextToken ||
                nextToken.type === TokenType.END_OF_FILE ||
                optionalBeforeArray ||
                (nextToken.type === TokenType.SYMBOL && ["|", "&", ")", "]", "}", ",", ";", "=", ">", ">>", ">>>"].includes(nextToken.value));
            if (canEndOptionalType) {
                this.tokens.skip();
                suffix += "?";
                if (optionalBeforeArray) {
                    suffix += this.parseTypeAnnotationSuffixText();
                }
            }
        }
        return suffix;
    }

    private parseReceiverTypeSuffix(baseToken: Token): {
        receiverType: Identifier;
        receiverTypeArguments?: Identifier[];
    } | null {
        if (this.tokens.peek()?.type !== TokenType.SYMBOL || this.tokens.peek()?.value !== "[") {
            return null;
        }

        const suffix = this.parseTypeAnnotationSuffixText();
        const lastToken = this.getLastReadToken() ?? baseToken;
        if (/^(\[\])+$/.test(suffix)) {
            const elementType = this.attachNodeBounds(
                new Identifier(`${baseToken.value}${suffix.slice(2)}`),
                baseToken,
                lastToken
            );
            return {
                receiverType: this.attachNodeBounds(new Identifier("Array"), baseToken, lastToken),
                receiverTypeArguments: [elementType]
            };
        }

        return {
            receiverType: this.attachNodeBounds(
                new Identifier(`${baseToken.value}${suffix}`),
                baseToken,
                lastToken
            )
        };
    }

    private parseTypeQueryOperandText(): string {
        const first = this.tokens.read();
        if (!first) {
            this.fail("Expected identifier after 'typeof' in type annotation", this.tokenAt(first));
        }

        let operand = "";
        if (first.type === TokenType.IDENTIFIER && first.value !== "import") {
            operand = first.value;
        } else if (first.type === TokenType.IDENTIFIER && first.value === "import") {
            operand = "import";
            const openParen = this.tokens.read();
            if (!openParen || openParen.type !== TokenType.SYMBOL || openParen.value !== "(") {
                this.fail("Expected '(' after 'import' in type query", this.tokenAt(openParen));
            }
            operand += "(";
            const moduleName = this.tokens.read();
            if (!moduleName || moduleName.type !== TokenType.STRING) {
                this.fail("Expected module string in 'import(...)' type query", this.tokenAt(moduleName));
            }
            operand += JSON.stringify(moduleName.value);
            const closeParen = this.tokens.read();
            if (!closeParen || closeParen.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after module string in 'import(...)' type query", this.tokenAt(closeParen));
            }
            operand += ")";
        } else {
            this.fail("Expected identifier after 'typeof' in type annotation", this.tokenAt(first));
        }

        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ".") {
            this.tokens.skip();
            const property = this.tokens.read();
            if (!property || property.type !== TokenType.IDENTIFIER) {
                this.fail("Expected property name in 'typeof' type query", this.tokenAt(property));
            }
            operand += `.${property.value}`;
        }
        return operand;
    }

    private isFunctionTypeAnnotationStart(): boolean {
        let depth = 1;
        for (let offset = 0; this.peekToken(offset); offset += 1) {
            const token = this.peekToken(offset);
            if (!token) {
                return false;
            }
            if (token.type === TokenType.SYMBOL && token.value === "(") {
                depth += 1;
            } else if (token.type === TokenType.SYMBOL && token.value === ")") {
                depth -= 1;
                if (depth === 0) {
                    return this.peekToken(offset + 1)?.type === TokenType.SYMBOL &&
                        (this.peekToken(offset + 1)?.value === "=>" || this.peekToken(offset + 1)?.value === "->");
                }
            }
        }
        return false;
    }

    private readParenthesizedTypeText(openParen: Token): string {
        let text = "";
        let depth = 1;
        while (this.tokens.hasMore && depth > 0) {
            const token = this.tokens.read();
            if (!token) {
                break;
            }
            if (token.type === TokenType.SYMBOL && token.value === "(") {
                depth += 1;
            } else if (token.type === TokenType.SYMBOL && token.value === ")") {
                depth -= 1;
                if (depth === 0) {
                    break;
                }
            }
            text = appendCompactTypeToken(text, token);
        }
        if (depth !== 0) {
            this.fail("Expected ')' to close function type annotation", this.tokenAt(openParen));
        }
        return text;
    }

    private readAngleBracketTypeText(): string {
        const open = this.tokens.read();
        if (open?.type !== TokenType.SYMBOL || open.value !== "<") {
            this.fail("Expected '<' to start generic type text", this.tokenAt(open));
        }
        let text = "";
        let depth = 1;
        while (this.tokens.hasMore && depth > 0) {
            const token = this.tokens.read();
            if (!token) {
                break;
            }
            if (token.type === TokenType.SYMBOL && token.value === "<") {
                depth += 1;
                text = appendCompactTypeToken(text, token);
                continue;
            }
            if (token.type === TokenType.SYMBOL && [">", ">>", ">>>"].includes(token.value)) {
                let remaining = token.value.length;
                while (remaining > 0 && depth > 0) {
                    depth -= 1;
                    remaining -= 1;
                    if (depth > 0) {
                        text += ">";
                    }
                }
                if (remaining > 0) {
                    this.tokens.items.splice(this.tokens.offset, 0, tokenWithValue(token, ">".repeat(remaining)));
                }
                continue;
            }
            text = appendCompactTypeToken(text, token);
        }
        if (depth !== 0) {
            this.fail("Expected '>' to close generic type text", this.tokenAt(open));
        }
        return text;
    }

    private isOpaqueTypeLiteralMemberStart(): boolean {
        const token = this.tokens.peek();
        const next = this.peekToken(1);
        if (!token) {
            return false;
        }
        if (token.type === TokenType.SYMBOL && token.value === "[") {
            return true;
        }
        if (token.type === TokenType.IDENTIFIER && token.value === "readonly" && next?.type === TokenType.SYMBOL && next.value === "[") {
            return true;
        }
        return false;
    }

    private isTypeLiteralMethodSignatureStart(): boolean {
        let offset = 0;
        const name = this.peekToken(offset);
        if (!name || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(name.type)) {
            return false;
        }
        offset += 1;
        if (this.peekToken(offset)?.type === TokenType.SYMBOL && this.peekToken(offset)?.value === "?") {
            offset += 1;
        }
        if (this.peekToken(offset)?.type === TokenType.SYMBOL && this.peekToken(offset)?.value === "<") {
            return true;
        }
        return this.peekToken(offset)?.type === TokenType.SYMBOL && this.peekToken(offset)?.value === "(";
    }

    private parseTypeLiteralMethodSignatureText(anonymous: boolean): string {
        let text = "";
        if (!anonymous) {
            const nameToken = this.tokens.read();
            if (!nameToken || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(nameToken.type)) {
                this.fail("Expected method name in type literal", this.tokenAt(nameToken));
            }
            text = typeTokenText(nameToken);
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
                this.tokens.skip();
                text += "?";
            }
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "<") {
            text += `<${this.readAngleBracketTypeText()}>`;
        }
        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after type literal method name", this.tokenAt(openParen));
        }
        text += `(${this.readParenthesizedTypeText(openParen)})`;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
            this.tokens.skip();
            text += `: ${this.parseConditionalTypeAnnotationText()}`;
        }
        return text;
    }

    private parseOpaqueTypeLiteralMemberText(): string {
        let text = "";
        let parenDepth = 0;
        let bracketDepth = 0;
        let braceDepth = 0;
        let angleDepth = 0;
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (!token) {
                break;
            }
            if (token.type === TokenType.SYMBOL) {
                if (token.value === "(") parenDepth += 1;
                else if (token.value === ")") parenDepth -= 1;
                else if (token.value === "[") bracketDepth += 1;
                else if (token.value === "]") bracketDepth -= 1;
                else if (token.value === "{") braceDepth += 1;
                else if (token.value === "}") {
                    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
                        break;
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
                    break;
                }
            }
            text += typeTokenText(this.tokens.read()!);
        }
        return text.trim();
    }

    private parseTypeArgumentListText(): string[] {
        const open = this.tokens.read();
        if (open?.type !== TokenType.SYMBOL || open.value !== "<") {
            this.fail("Expected '<' to start type argument list", this.tokenAt(open));
        }

        const args: string[] = [];
        while (this.tokens.hasMore) {
            args.push(this.parseConditionalTypeAnnotationText());
            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                continue;
            }
            if (this.consumeGenericCloseAngle()) {
                break;
            }
            this.fail("Expected ',' or '>' in type argument list", this.tokenAt(separator));
        }
        return args;
    }

    private fail(message: string, token?: Token, recoveryHint?: RecoveryHint): never {
        throw new ParseError(message, token, recoveryHint);
    }

    private canRecoverMissingMemberIdentifier(operator: Token, nextToken?: Token): boolean {
        if (!nextToken || nextToken.type === TokenType.END_OF_FILE) {
            return false;
        }
        if (hasLineBreakBetween(operator, nextToken)) {
            return true;
        }
        return nextToken.type === TokenType.SYMBOL && (nextToken.value === "}" || nextToken.value === ";");
    }

    private isVariableDeclarationKeyword(value: string): boolean {
        if (this.language === "typescript") {
            return value === "let" || value === "var" || value === "const";
        }
        return VARIABLE_DECLARATION_KEYWORDS.includes(value as VariableDeclarationKind);
    }

    private startsVariableDeclaration(): boolean {
        const token = this.tokens.peek();
        if (token?.type !== TokenType.IDENTIFIER || !this.isVariableDeclarationKeyword(token.value)) return false;
        if (token.value !== "val") return true;
        const next = this.peekToken(1);
        return next?.type === TokenType.IDENTIFIER || next?.value === "{" ||
            (next?.value === "<" && !this.startsGenericCall()) ||
            (next?.value === "[" && next.range.start.offset > token.range.end.offset);
    }

    private startsFunctionDeclaration(): boolean {
        const token = this.tokens.peek();
        if (token?.type !== TokenType.IDENTIFIER || !this.isFunctionDeclarationKeyword(token.value)) return false;
        if (token.value === "function") return true;
        const next = this.peekToken(1);
        if (next?.value === "<") return !this.startsGenericCall();
        return next?.type === TokenType.IDENTIFIER || next?.value === "*";
    }

    private startsGenericCall(): boolean {
        const checkpoint = this.beginTokenCheckpoint();
        this.tokens.skip();
        const invocation = this.tryParseInvocationTypeArguments();
        this.restoreTokenCheckpoint(checkpoint);
        return invocation !== null;
    }

    private startsMatchBody(): boolean {
        const first = this.tokens.peek();
        if (first?.type !== TokenType.SYMBOL) return false;
        if (first.value !== "(") return first.value === "{";
        let depth = 1;
        for (let index = 1; ; index++) {
            const token = this.peekToken(index);
            if (!token || token.type === TokenType.END_OF_FILE) return false;
            if (token.type !== TokenType.SYMBOL) continue;
            if (token.value === "(") depth++;
            if (token.value === ")" && --depth === 0) return this.peekToken(index + 1)?.value === "{";
        }
    }

    private isFunctionDeclarationKeyword(value: string): boolean {
        if (this.language === "typescript") {
            return value === "function";
        }
        return FUNCTION_DECLARATION_KEYWORDS.includes(value as FunctionDeclarationKind);
    }

    private peekToken(offset: number = 0): Token | undefined {
        return this.tokens.items[this.tokens.offset + offset];
    }

    private isDeclareFunctionStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            this.isFunctionDeclarationKeyword(second.value)
        );
    }

    private isDeclareTypeAliasStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            second.value === "type"
        );
    }

    private isTypeAliasStatementStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "type" &&
            second?.type === TokenType.IDENTIFIER
        );
    }

    private isDeclareVariableStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            this.isVariableDeclarationKeyword(second.value) &&
            !(second.value === "const" && this.peekToken(2)?.type === TokenType.IDENTIFIER && this.peekToken(2)?.value === "enum")
        );
    }

    private isAsyncFunctionDeclarationStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "async" &&
            second?.type === TokenType.IDENTIFIER &&
            this.isFunctionDeclarationKeyword(second.value)
        );
    }

    private isSyncFunctionDeclarationStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "sync" &&
            second?.type === TokenType.IDENTIFIER &&
            this.isFunctionDeclarationKeyword(second.value)
        );
    }

    private isDeclareClassStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            (second.value === "class" ||
                (second.value === "abstract" && this.peekToken(2)?.type === TokenType.IDENTIFIER && this.peekToken(2)?.value === "class"))
        );
    }

    private isDeclareInterfaceStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            second.value === "interface"
        );
    }

    private isDeclareNamespaceStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            second?.type === TokenType.IDENTIFIER &&
            (second.value === "namespace" || second.value === "module" || second.value === "global")
        );
    }

    private isConstEnumStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "const" &&
            second?.type === TokenType.IDENTIFIER &&
            second.value === "enum"
        );
    }

    private isDeclareEnumStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        const third = this.peekToken(2);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "declare" &&
            ((second?.type === TokenType.IDENTIFIER && second.value === "enum") ||
                (second?.type === TokenType.IDENTIFIER && second.value === "const" && third?.type === TokenType.IDENTIFIER && third.value === "enum"))
        );
    }

    private isAbstractClassStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "abstract" &&
            second?.type === TokenType.IDENTIFIER &&
            second.value === "class"
        );
    }

    private isLabeledStatementStart(): boolean {
        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return first?.type === TokenType.IDENTIFIER && second?.type === TokenType.SYMBOL && second.value === ":";
    }

    private isTypeScriptExportAssignmentStart(): boolean {
        if (this.language !== "typescript") {
            return false;
        }

        const first = this.peekToken(0);
        const second = this.peekToken(1);
        return (
            first?.type === TokenType.IDENTIFIER &&
            first.value === "export" &&
            second?.type === TokenType.SYMBOL &&
            second.value === "="
        );
    }

    private getLastReadToken(): Token | undefined {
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

    private tokenAt(preferred?: Token): Token | undefined {
        return preferred ?? this.tokens.peek() ?? this.getLastReadToken();
    }

    private endsWithStatementBlock(statement: Statement | undefined): boolean {
        if (statement instanceof ExportStatement) return this.endsWithStatementBlock(statement.declaration);
        if (statement instanceof IfStatement) return this.endsWithStatementBlock(statement.elseBranch ?? statement.thenBranch);
        if (statement instanceof WhileStatement || statement instanceof ForStatement) return this.endsWithStatementBlock(statement.body);
        return statement instanceof BlockStatement || statement instanceof TryStatement || statement instanceof SwitchStatement ||
            statement instanceof FunctionStatement || statement instanceof ClassStatement || statement instanceof InterfaceStatement ||
            statement instanceof NamespaceStatement || statement instanceof EnumStatement;
    }

    private consumeStatementSeparator(
        context: "file" | "block",
        previousToken: Token | undefined,
        statement?: Statement
    ): void {
        if (!this.tokens.hasMore) {
            return;
        }

        const next = this.tokens.peek();
        if (context === "file" && isEofToken(next)) {
            this.tokens.skip();
            return;
        }

        if (next?.type === TokenType.SYMBOL && next.value === ";") {
            this.tokens.skip();
            return;
        }

        if (context === "block" && next?.type === TokenType.SYMBOL && next.value === "}") {
            return;
        }

        if (hasLineBreakBetween(previousToken, next)) {
            return;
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

    private consumeSwitchStatementSeparator(previousToken: Token | undefined): void {
        if (!this.tokens.hasMore) {
            return;
        }

        const next = this.tokens.peek();
        if (next?.type === TokenType.SYMBOL && next.value === ";") {
            this.tokens.skip();
            return;
        }

        if (next?.type === TokenType.SYMBOL && next.value === "}") {
            return;
        }

        if (next?.type === TokenType.IDENTIFIER && (next.value === "case" || next.value === "default")) {
            return;
        }

        if (hasLineBreakBetween(previousToken, next)) {
            return;
        }

        this.fail("Expected ';', newline, 'case', 'default', or '}' between switch statements", next, "switch");
    }

    private buildBinary(operator: BinaryOperator, operatorToken: Token, left: Expr, right: Expr): BinaryExpression {
        const binary = this.attachNodeBounds(new BinaryExpression(operator, left, right), left.firstToken, right.lastToken ?? this.getLastReadToken());
        if (operatorToken.type === TokenType.IDENTIFIER && (operatorToken.value === "and" || operatorToken.value === "or")) {
            binary.matcherCombinator = true;
        }
        return this.attachNonEnumerableToken(binary, "operatorToken", operatorToken);
    }

    private binaryOperatorFromToken(token: Token | undefined): InfixOperator | undefined {
        if (!token) {
            return undefined;
        }

        if (this.matcherPatternDepth > 0) {
            if (token.type === TokenType.IDENTIFIER && token.value === "and") return "&&";
            if (token.type === TokenType.IDENTIFIER && token.value === "or") return "||";
            return undefined;
        }

        if (token.type === TokenType.SYMBOL) {
            const candidate = token.value as InfixOperator;
            return candidate in BINARY_OPERATOR_INFO ? candidate : undefined;
        }

        if (token.type === TokenType.IDENTIFIER && (token.value === "in" || token.value === "is" || token.value === "instanceof")) {
            return token.value as BinaryOperator;
        }

        return undefined;
    }

    private parseBinaryExpression(minPrecedence: number = 1): Expr {
        let left = this.parseUnary();

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (
                this.subjectMatchArmBodyDepth > 0 &&
                token?.type === TokenType.SYMBOL &&
                (token.value === "<" || token.value === "<=" || token.value === ">" || token.value === ">=") &&
                left.lastToken &&
                hasLineBreakBetween(left.lastToken, token) &&
                this.isMatchArmStart(true)
            ) {
                break;
            }
            const operator = this.binaryOperatorFromToken(token);
            if (!operator) {
                break;
            }

            const info = BINARY_OPERATOR_INFO[operator];
            if (!info || info.precedence < minPrecedence) {
                break;
            }

            this.tokens.skip();
            const nextMinPrecedence = info.assoc === "left" ? info.precedence + 1 : info.precedence;
            const right = operator === "is"
                ? this.parseMatcherPattern()
                : this.parseBinaryExpression(nextMinPrecedence);

            if (operator === "..." || operator === "..<") {
                left = this.attachNodeBounds(new RangeExpression(left, right, operator === "..<"), left.firstToken, right.lastToken ?? this.getLastReadToken());
                continue;
            }

            left = this.buildBinary(operator, token as Token, left, right);
        }

        return left;
    }

    private parseMatcherPattern(allowBindings = false): Expr {
        this.matcherPatternDepth += 1;
        if (allowBindings) this.matcherBindingDepth += 1;
        try {
            return this.parseBinaryExpression();
        } finally {
            if (allowBindings) this.matcherBindingDepth -= 1;
            this.matcherPatternDepth -= 1;
        }
    }

    private parseArrayLiteral(): ArrayLiteral | ArrayComprehension {
        const startToken = this.getLastReadToken();
        const elements: Expr[] = [];
        let hasMatcherWildcard = false;
        let hasElementSeparator = false;

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (token?.type === TokenType.SYMBOL && token.value === "]") {
                const closeBracket = this.tokens.read();
                const onlyElement = elements[0];
                if (
                    !hasElementSeparator &&
                    elements.length === 1 &&
                    onlyElement instanceof SpreadExpression &&
                    onlyElement.comprehensionElement === true &&
                    onlyElement.argument instanceof ArrayComprehension
                ) {
                    return this.attachNodeBounds(onlyElement.argument, startToken, closeBracket);
                }
                return this.attachNodeBounds(new ArrayLiteral(elements), startToken, closeBracket);
            }

            if (token?.type === TokenType.SYMBOL && token.value === ",") {
                const comma = this.tokens.read();
                hasElementSeparator = true;
                elements.push(this.attachNodeBounds(new ArrayHole(), comma, comma));
                continue;
            }

            const nextToken = this.peekToken(1);
            const standaloneMatcherWildcard = this.matcherPatternDepth > 0 &&
                token?.type === TokenType.SYMBOL && token.value === "..." &&
                nextToken?.type === TokenType.SYMBOL && (nextToken.value === "," || nextToken.value === "]");
            if (standaloneMatcherWildcard) {
                if (hasMatcherWildcard) {
                    this.fail("Array matcher patterns may contain only one '...' wildcard", this.tokenAt(token));
                }
                hasMatcherWildcard = true;
                this.tokens.skip();
                const missing = this.attachNodeBounds(new MissingExpression(), token, token);
                elements.push(this.attachNodeBounds(new SpreadExpression(missing, true), token, token));
            } else if (
                this.language === "vexa" &&
                token?.type === TokenType.IDENTIFIER &&
                token.value === "for"
            ) {
                const comprehension = this.parseArrayComprehension(token);
                elements.push(this.attachNodeBounds(
                    new SpreadExpression(comprehension, undefined, true),
                    comprehension.firstToken,
                    comprehension.lastToken
                ));
            } else {
                this.arrayLiteralElementDepth += 1;
                try {
                    elements.push(this.parseAssignment());
                } finally {
                    this.arrayLiteralElementDepth -= 1;
                }
            }

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                hasElementSeparator = true;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "]") {
                    continue;
                }
                continue;
            }

            if (separator?.type === TokenType.SYMBOL && separator.value === "]") {
                continue;
            }

            break;
        }

        this.fail("Expected ',' or ']' in array literal", this.tokenAt());
    }

    private parseArrayComprehension(startToken: Token | undefined): ArrayComprehension {
        const loop = this.parseForStatement(true);
        if (loop.isAwait) {
            this.fail("Array comprehensions do not support 'for await'", loop.firstToken);
        }
        if (!loop.iterationKind || !loop.iterator || !loop.iterable) {
            this.fail("Array comprehensions require a for-in or for-of iterator", loop.firstToken);
        }
        if (!(loop.iterator instanceof VarStatement) && !(loop.iterator instanceof Identifier)) {
            this.fail("Array comprehension iterators must be identifiers or declarations", loop.iterator.firstToken);
        }
        if (!(loop.body instanceof ExprStatement)) {
            this.fail("Array comprehension bodies must be expressions", loop.body.firstToken);
        }

        return this.attachNodeBounds(
            new ArrayComprehension(
                loop.iterator as VarStatement | Identifier,
                loop.iterable,
                (loop.body as ExprStatement).expression,
                loop.iterationKind
            ),
            startToken,
            loop.lastToken
        );
    }

    private parseObjectLiteral(): ObjectLiteral {
        const startToken = this.getLastReadToken();
        if (!(startToken?.type === TokenType.SYMBOL && startToken.value === "{")) {
            this.fail("Expected '{' to start object literal", this.tokenAt(startToken));
        }
        return this.parseObjectLiteralFromConsumedOpen(startToken);
    }

    private parseObjectLiteralFromConsumedOpen(startToken: Token): ObjectLiteral {
        const properties: ObjectLiteralProperty[] = [];
        let trailingComma = false;

        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "}") {
            this.tokens.skip();
            return this.withNodeBounds(startToken, () => {
                return new ObjectLiteral(properties, trailingComma || undefined);
            });
        }

        while (this.tokens.hasMore) {
            const next = this.tokens.peek();
            if (next?.type === TokenType.SYMBOL && next.value === "}") {
                this.tokens.skip();
                return this.withNodeBounds(startToken, () => {
                    return new ObjectLiteral(properties, trailingComma || undefined);
                });
            }

            if (next?.type === TokenType.SYMBOL && next.value === "...") {
                const spreadToken = this.tokens.read()!;
                const argument = this.parseAssignment();
                properties.push(
                    this.attachNodeBounds(
                        new ObjectSpreadProperty(argument),
                        spreadToken,
                        argument.lastToken ?? this.getLastReadToken() ?? spreadToken
                    )
                );
            } else {
                const modifier = this.objectMethodModifier();
                if (modifier) this.tokens.skip();

                const parsedKey = this.parseObjectLiteralKey();
                const key: Expr = parsedKey.key;
                const computed: boolean = parsedKey.computed;
                let separator = this.tokens.peek();

                if (!modifier && !computed && key instanceof Identifier && separator?.type === TokenType.SYMBOL &&
                    (separator.value === "," || separator.value === "}" || (this.inAssignmentPattern && separator.value === "="))) {
                    const target = this.attachNodeBounds(new Identifier(key.name), key.firstToken, key.lastToken);
                    let value: Expr = target;
                    if (separator.value === "=") {
                        this.tokens.skip();
                        const initializer = this.parseAssignment();
                        value = this.attachNodeBounds(new AssignmentExpression("=", target, initializer), key.firstToken, initializer.lastToken);
                    }
                    properties.push(this.attachNodeBounds(new ObjectProperty(key, value, undefined, true), key.firstToken, value.lastToken));
                } else {
                    let methodTypeParameters: TypeParameter[] | undefined;
                    if (separator?.type === TokenType.SYMBOL && separator.value === "<") {
                        methodTypeParameters = this.parseTypeParameterList();
                        separator = this.tokens.peek();
                    }

                    if (separator?.type === TokenType.SYMBOL && separator.value === "(") {
                    const openParen = this.tokens.read();
                    const parameters = this.parseFunctionParameters();
                    const closeParen = this.tokens.read();
                    if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                        this.fail("Expected '(' before object method parameters", this.tokenAt(openParen));
                    }
                    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                        this.fail("Expected ')' after object method parameters", this.tokenAt(closeParen));
                    }
                    let returnType: Identifier | undefined;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                        this.tokens.skip();
                        returnType = this.parseReturnTypeAnnotationNode();
                    }
                    const body = this.parseBlockStatement();
                    const value: FunctionExpression = new FunctionExpression(
                        body,
                        parameters,
                        undefined,
                        undefined,
                        undefined,
                        undefined,
                        modifier === "async" || undefined,
                        modifier === "sync" || undefined
                    );
                    if (methodTypeParameters && methodTypeParameters.length > 0) {
                        value.typeParameters = methodTypeParameters;
                    }
                    if (!computed && key instanceof Identifier) {
                        value.name = this.attachNodeBounds(
                            new Identifier((key as Identifier).name),
                            key.firstToken,
                            key.lastToken
                        );
                    }
                    if (returnType) {
                        value.returnType = returnType;
                    }
                    properties.push(
                        this.attachNodeBounds(
                            new ObjectProperty(
                                key,
                                this.attachNodeBounds(value, key.firstToken, body.lastToken ?? this.getLastReadToken() ?? key.lastToken ?? key.firstToken),
                                computed || undefined,
                                undefined,
                                true,
                                modifier === "get" || modifier === "set" ? modifier : undefined
                            ),
                            next,
                            body.lastToken ?? this.getLastReadToken() ?? key.lastToken ?? key.firstToken
                        )
                    );
                    } else {
                    if (modifier) this.fail("Expected '(' after object method name", separator);
                    const colon = this.tokens.read();
                    if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                        this.fail("Expected ':' after object key", colon);
                    }

                    const value = this.parseAssignment();
                    properties.push(
                        this.attachNodeBounds(
                            new ObjectProperty(key, value, computed || undefined),
                            key.firstToken,
                            this.getLastReadToken() ?? key.lastToken ?? key.firstToken
                        )
                    );
                    }
                }
            }

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                trailingComma = this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "}";
                continue;
            }

            if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                this.tokens.skip();
                return this.withNodeBounds(startToken, () => {
                    return new ObjectLiteral(properties, trailingComma || undefined);
                });
            }

            break;
        }

        this.fail("Expected ',' or '}' in object literal", this.tokenAt());
    }

    private parseObjectLiteralKey(): { key: Expr; computed: boolean } {
        const token = this.tokens.read();

        if (token?.type === TokenType.SYMBOL && token.value === "[") {
            const key = this.parseExpressionOrThrow();
            const close = this.tokens.read();
            if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                this.fail("Expected ']' after computed object key", this.tokenAt(close));
            }
            return { key, computed: true };
        }

        if (token?.type === TokenType.IDENTIFIER) {
            return { key: this.buildIdentifierFromToken(token), computed: false };
        }

        if (token?.type === TokenType.STRING) {
            return {
                key: this.attachNodeBounds(new StringLiteral(token.value), token, token),
                computed: false
            };
        }

        if (token?.type === TokenType.NUMBER) {
            const normalizedNumberText = token.value.replace(/_/g, "");
            const explicitInt = normalizedNumberText.endsWith("i");
            if (explicitInt && this.language === "typescript") {
                this.fail("The 'i' integer suffix is only available in VexaScript", this.tokenAt(token));
            }
            const numericText = explicitInt ? normalizedNumberText.slice(0, -1) : normalizedNumberText;
            const numericValue = Number(numericText);
            if (!Number.isFinite(numericValue) || normalizedNumberText.endsWith("n") || normalizedNumberText.endsWith("N") || normalizedNumberText.endsWith("L")) {
                this.fail("Expected identifier, string, number, or computed key in object literal", this.tokenAt(token));
            }
            const key = explicitInt
                ? this.attachNodeBounds(new IntLiteral(numericValue | 0, true), token, token)
                : normalizedNumberText.includes(".") || normalizedNumberText.includes("e") || normalizedNumberText.includes("E")
                ? this.attachNodeBounds(new FloatLiteral(numericValue), token, token)
                : this.attachNodeBounds(new IntLiteral(numericValue), token, token);
            return { key, computed: false };
        }

        this.fail("Expected identifier, string, number, or computed key in object literal", this.tokenAt(token));
    }

    private parseFunctionExpression(functionKeyword: Token, async: boolean = false, sync: boolean = false): FunctionExpression {
        let generator = false;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "*") {
            this.tokens.skip();
            generator = true;
        }

        let name: Identifier | undefined;
        const maybeName = this.tokens.peek();
        if (maybeName?.type === TokenType.IDENTIFIER) {
            this.tokens.skip();
            name = this.buildIdentifierFromToken(maybeName);
        }

        const typeParameters = this.parseTypeParameterList();
        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after function keyword", this.tokenAt(openParen));
        }
        const parameters = this.parseFunctionParameters();
        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after function parameters", this.tokenAt(closeParen));
        }
        let returnType: Identifier | undefined;
        const maybeColon = this.tokens.peek();
        if (maybeColon?.type === TokenType.SYMBOL && maybeColon.value === ":") {
            this.tokens.skip();
            returnType = this.parseReturnTypeAnnotationNode();
        }
        const body = this.parseBlockStatement();
        const expression: FunctionExpression = new FunctionExpression(body, parameters);
        if (typeParameters.length) expression.typeParameters = typeParameters;
        if (async) {
            expression.async = true;
        }
        if (sync) {
            expression.sync = true;
        }
        if (generator) {
            expression.generator = true;
        }
        if (name) {
            expression.name = name;
        }
        this.attachNonEnumerableToken(expression, "parametersCloseParen", closeParen);
        if (returnType) {
            expression.returnType = returnType;
        }
        return this.attachNodeBounds(
            expression,
            functionKeyword,
            body.lastToken ?? this.getLastReadToken() ?? functionKeyword
        );
    }

    private parseClassLike(options: {
        declared?: boolean;
        expression?: boolean;
        classKeyword?: Token;
    } = {}): ClassStatement | ClassExpression {
        const declared = options.declared ?? false;
        const expression = options.expression ?? false;
        let classKeyword: Token | undefined = options.classKeyword ?? this.tokens.read();
        let isAbstractClass = false;
        const startToken = classKeyword;
        if (!options.classKeyword && classKeyword?.type === TokenType.IDENTIFIER && classKeyword.value === "abstract") {
            isAbstractClass = true;
            classKeyword = this.tokens.read();
        }
        if (classKeyword?.type !== TokenType.IDENTIFIER || classKeyword.value !== "class") {
            this.fail("Expected class declaration statement", this.tokenAt(classKeyword));
        }

        let className: Identifier | undefined;
        const classNameToken = this.tokens.peek();
        if (
            classNameToken?.type === TokenType.IDENTIFIER &&
            classNameToken.value !== "extends" &&
            classNameToken.value !== "implements"
        ) {
            this.tokens.skip();
            className = this.buildIdentifierFromToken(classNameToken);
        } else if (!expression) {
            this.fail("Expected class name after 'class'", this.tokenAt(classNameToken));
        }

        const typeParameters = this.parseTypeParameterList();

        let primaryConstructorParameters: ClassPrimaryConstructorParameter[] | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
            if (this.language !== "vexa") {
                this.fail("Class primary constructor syntax is only available in VexaScript mode", this.tokenAt());
            }

            this.tokens.skip();
            primaryConstructorParameters = this.parseClassPrimaryConstructorParameters();

            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after class primary constructor parameters", this.tokenAt(closeParen));
            }
        }

        let extendsType: Identifier | undefined;
        let extendsArguments: Expr[] | undefined;
        let extendsArgumentsCloseParen: Token | undefined;
        let implementsTypes: Identifier[] | undefined;
        const classDelegates: ClassDelegate[] = [];

        if (this.language === "vexa" && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
            this.tokens.skip();
            const colonTypes: Identifier[] = [];
            while (this.tokens.hasMore) {
                const typeAnnotation = this.parseTypeAnnotationNode();
                if (
                    colonTypes.length === 0 &&
                    this.tokens.peek()?.type === TokenType.SYMBOL &&
                    this.tokens.peek()?.value === "("
                ) {
                    const parsedArguments = this.parseCallArgumentList();
                    extendsArguments = parsedArguments.args;
                    extendsArgumentsCloseParen = parsedArguments.close;
                }
                if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "by") {
                    const byToken = this.tokens.read()!;
                    const delegateExpression = this.parseClassDelegateExpression();
                    classDelegates.push(this.attachNodeBounds(new ClassDelegate(typeAnnotation, delegateExpression), typeAnnotation.firstToken, delegateExpression.lastToken ?? this.getLastReadToken() ?? byToken));
                }
                colonTypes.push(typeAnnotation);
                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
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
            this.tokens.peek()?.type === TokenType.IDENTIFIER &&
            (this.tokens.peek()?.value === "extends" || this.tokens.peek()?.value === "implements")
        ) {
            const keyword = this.tokens.read()!.value;
            if (keyword === "extends") {
                const typeAnnotation = this.parseHeritageTypeNode();
                if (extendsType === undefined) {
                    extendsType = typeAnnotation;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                        const parsedArguments = this.parseCallArgumentList();
                        extendsArguments = parsedArguments.args;
                        extendsArgumentsCloseParen = parsedArguments.close;
                    }
                } else {
                    extraExtendsTypes.push(typeAnnotation);
                }
                continue;
            }
            const clauseTypes: Identifier[] = [];
            while (this.tokens.hasMore) {
                const typeAnnotation = this.parseHeritageTypeNode();
                if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "by") {
                    const byToken = this.tokens.read()!;
                    const delegateExpression = this.parseClassDelegateExpression();
                    classDelegates.push(this.attachNodeBounds(new ClassDelegate(typeAnnotation, delegateExpression), typeAnnotation.firstToken, delegateExpression.lastToken ?? this.getLastReadToken() ?? byToken));
                }
                clauseTypes.push(typeAnnotation);

                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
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
            const classLike = expression
                ? new ClassExpression(members)
                : new ClassStatement(className!, members);
            if (declared) {
                (classLike as ClassStatement).declared = true;
            }
            if (isAbstractClass) {
                classLike.abstract = true;
            }
            if (className) {
                classLike.name = className;
            }
            if (typeParameters.length > 0) {
                classLike.typeParameters = typeParameters;
            }
            if (extendsType) {
                classLike.extendsType = extendsType;
            }
            if (extendsArguments !== undefined) {
                classLike.extendsArguments = extendsArguments;
            }
            if (extendsArgumentsCloseParen) {
                this.attachNonEnumerableToken(classLike, "extendsArgumentsCloseParen", extendsArgumentsCloseParen);
            }
            if (implementsTypes && implementsTypes.length > 0) {
                classLike.implementsTypes = implementsTypes;
            }
            if (extraExtendsTypes.length > 0) {
                classLike.extraExtendsTypes = extraExtendsTypes;
            }
            if (extraImplementsTypes.length > 0) {
                classLike.extraImplementsTypes = extraImplementsTypes;
            }
            if (classDelegates.length > 0) {
                classLike.classDelegates = classDelegates;
            }
            if (primaryConstructorParameters !== undefined) {
                classLike.primaryConstructorParameters = primaryConstructorParameters;
            }
            if (initBlocks.length > 0) {
                classLike.initBlocks = initBlocks;
            }
            return classLike;
        };

        const openBrace = this.tokens.peek();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            if (this.language === "vexa" && !expression) {
                return this.attachNodeBounds(buildClassLike([]), startToken, this.getLastReadToken() ?? classKeyword);
            }

            this.fail("Expected '{' to start class body", this.tokenAt(openBrace));
        }
        this.tokens.skip();

        const members: ClassMember[] = [];
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close class body", this.tokenAt(openBrace), "block");
            }
            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                return this.attachNodeBounds(buildClassLike(members), startToken, this.getLastReadToken() ?? classKeyword);
            }

            if (token?.type === TokenType.SYMBOL && token.value === ";") {
                this.tokens.skip();
                continue;
            }

            if (
                this.language === "vexa" &&
                token?.type === TokenType.IDENTIFIER &&
                token.value === "init" &&
                this.peekToken(1)?.type === TokenType.SYMBOL &&
                this.peekToken(1)?.value === "{"
            ) {
                const initKeyword = this.tokens.read()!;
                const body = this.parseBlockStatement();
                initBlocks.push(this.attachNodeBounds(new ClassInitBlock(body), initKeyword, body.lastToken ?? initKeyword));
                this.consumeStatementSeparator("block", this.getLastReadToken());
                continue;
            }

            const parsedMembers = this.parseClassMember(declared);
            members.push(...parsedMembers);
            const last = parsedMembers[parsedMembers.length - 1];
            const body = last instanceof ClassMethodMember && !last.missingBody ? last.body : undefined;
            this.consumeStatementSeparator("block", this.getLastReadToken(), body);
        }

        this.fail("Expected '}' to close class body", this.tokenAt(openBrace), "block");
    }

    private parseClassExpression(classKeyword: Token): ClassExpression {
        return this.parseClassLike({ expression: true, classKeyword }) as ClassExpression;
    }

    private parseArrowFunctionBody(): Expr | BlockStatement {
        const maybeBlock = this.tokens.peek();
        if (maybeBlock?.type === TokenType.SYMBOL && maybeBlock.value === "{") {
            return this.parseBlockStatement();
        }
        return this.parseAssignment();
    }

    private parseTailLambdaArgument(modifier?: "async" | "sync"): ArrowFunctionExpression {
        if (modifier) {
            this.tokens.skip();
        }
        const lambda = this.parseBraceLambdaExpression();
        if (modifier === "async") {
            lambda.async = true;
        } else if (modifier === "sync") {
            lambda.sync = true;
        }
        return lambda;
    }

    private tailLambdaModifier(): "async" | "sync" | undefined {
        const modifier = this.tokens.peek();
        const openBrace = this.peekToken(1);
        if (
            modifier?.type !== TokenType.IDENTIFIER ||
            (modifier.value !== "async" && modifier.value !== "sync") ||
            openBrace?.type !== TokenType.SYMBOL ||
            openBrace.value !== "{" ||
            hasLineBreakBetween(modifier, openBrace)
        ) {
            return undefined;
        }
        return modifier.value;
    }

    private parseBraceLambdaExpression(implicitParameterName: string | null = "it"): ArrowFunctionExpression {
        const openBrace = this.tokens.peek();
        if (!(openBrace?.type === TokenType.SYMBOL && openBrace.value === "{")) {
            this.fail("Expected '{' to start tail lambda", this.tokenAt(openBrace));
        }
        this.tokens.skip();
        return this.parseBraceLambdaExpressionFromConsumedOpen(openBrace, implicitParameterName);
    }

    private parseBraceLambdaExpressionFromConsumedOpen(openBrace: Token, implicitParameterName: string | null = "it"): ArrowFunctionExpression {
        const explicitParametersStart = this.tokens.offset;
        const explicitParameters: FunctionParameter[] = [];
        let hasExplicitParameterArrow = false;
        const firstExplicitParameter = this.tokens.peek();
        if (
            firstExplicitParameter?.type === TokenType.IDENTIFIER ||
            (firstExplicitParameter?.type === TokenType.SYMBOL &&
                (firstExplicitParameter.value === "{" || firstExplicitParameter.value === "["))
        ) {
            try {
                while (this.tokens.hasMore) {
                    const parameterToken = this.tokens.peek();
                    if (!parameterToken || !(
                        parameterToken.type === TokenType.IDENTIFIER ||
                        (parameterToken.type === TokenType.SYMBOL &&
                            (parameterToken.value === "{" || parameterToken.value === "["))
                    )) {
                        break;
                    }
                    const parameterName = this.parseBindingName();
                    let parameterOptional = false;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
                        this.tokens.skip();
                        parameterOptional = true;
                    }
                    let parameterTypeAnnotation: Identifier | undefined;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                        this.tokens.skip();
                        parameterTypeAnnotation = this.parseTypeAnnotationNode();
                    }

                    const parameter: FunctionParameter = new FunctionParameter(parameterName);
                    if (parameterOptional) {
                        parameter.optional = true;
                    }
                    if (parameterTypeAnnotation) {
                        parameter.typeAnnotation = parameterTypeAnnotation;
                    }
                    explicitParameters.push(
                        this.attachNodeBounds(
                            parameter,
                            parameterToken,
                            this.getLastReadToken() ?? parameterToken
                        )
                    );
                    const separator = this.tokens.peek();
                    if (!(separator?.type === TokenType.SYMBOL && separator.value === ",")) {
                        break;
                    }
                    this.tokens.skip();
                }

                const maybeArrow = this.tokens.peek();
                if (maybeArrow?.type === TokenType.SYMBOL && maybeArrow.value === "->" && explicitParameters.length > 0) {
                    hasExplicitParameterArrow = true;
                    this.tokens.skip();
                } else {
                    this.tokens.offset = explicitParametersStart;
                }
            } catch {
                explicitParameters.length = 0;
                this.tokens.offset = explicitParametersStart;
            }
        }

        const statements: Statement[] = [];
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close tail lambda", this.tokenAt(openBrace), "block");
            }

            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                break;
            }

            const statementStartOffset = this.tokens.offset;
            const statement = this.parseStatement();
            if (!statement) {
                continue;
            }
            statements.push(statement);

            try {
                const previousToken =
                    this.tokens.offset > statementStartOffset
                        ? this.tokens.items[this.tokens.offset - 1]
                        : undefined;
                this.consumeStatementSeparator("block", previousToken, statement);
            } catch (error) {
                this.emitErrorFrom(error);
                if (error instanceof ParseError) {
                    this.recover(error.recoveryHint, error.token);
                } else {
                    this.recover();
                }
            }
        }

        const blockStatements = this.applyImplicitTailLambdaReturn(statements);
        const block = this.attachNodeBounds(
            new BlockStatement(blockStatements),
            openBrace,
            this.getLastReadToken() ?? openBrace
        );
        let parameters: FunctionParameter[];
        if (hasExplicitParameterArrow) {
            parameters = explicitParameters;
        } else if (implicitParameterName) {
            const identifier = this.attachNodeBounds(
                new Identifier(implicitParameterName),
                openBrace,
                openBrace
            );
            const parameter = this.attachNodeBounds(
                new FunctionParameter(identifier),
                openBrace,
                openBrace
            );
            parameters = [parameter];
        } else {
            parameters = [];
        }
        if (block.body.length === 1 && block.body[0] instanceof ExprStatement) {
            const expressionBody = (block.body[0] as ExprStatement).expression;
            return this.attachNodeBounds(
                new ArrowFunctionExpression(expressionBody, parameters),
                openBrace,
                block.lastToken ?? this.getLastReadToken() ?? openBrace
            );
        }
        return this.attachNodeBounds(
            new ArrowFunctionExpression(block, parameters),
            openBrace,
            block.lastToken ?? this.getLastReadToken() ?? openBrace
        );
    }

    private objectMethodModifier(): "get" | "set" | "async" | "sync" | undefined {
        const first = this.tokens.peek();
        if (first?.type !== TokenType.IDENTIFIER) return undefined;
        const name = first.value;
        if (name !== "get" && name !== "set" && name !== "async" && name !== "sync") return undefined;
        const key = this.peekToken(1);
        if (key?.type === TokenType.IDENTIFIER || key?.type === TokenType.STRING || key?.type === TokenType.NUMBER ||
            (key?.type === TokenType.SYMBOL && key.value === "[")) return name;
        return undefined;
    }

    private shouldTryObjectLiteralBeforeBraceLambda(): boolean {
        const first = this.tokens.peek();
        if (!first) {
            return false;
        }
        if (first.type === TokenType.SYMBOL) {
            return first.value === "}" || first.value === "..." || first.value === "[";
        }
        if (first.type !== TokenType.IDENTIFIER && first.type !== TokenType.STRING && first.type !== TokenType.NUMBER) {
            return false;
        }
        if (this.objectMethodModifier()) return true;
        const second = this.peekToken(1);
        return second?.type === TokenType.SYMBOL && [":", ",", "(", "<", "}"].includes(second.value);
    }

    private parseBraceExpressionFromConsumedOpen(openBrace: Token): Expr {
        if (this.shouldTryObjectLiteralBeforeBraceLambda()) {
            const checkpoint = this.beginTokenCheckpoint();
            try {
                const objectLiteral = this.parseObjectLiteralFromConsumedOpen(openBrace);
                if (
                    this.language === "vexa" &&
                    !objectLiteral.trailingComma &&
                    objectLiteral.properties.length === 1 &&
                    objectLiteral.properties[0] instanceof ObjectProperty &&
                    (objectLiteral.properties[0] as ObjectProperty).shorthand &&
                    (objectLiteral.properties[0] as ObjectProperty).key instanceof Identifier
                ) {
                    this.restoreTokenCheckpoint(checkpoint);
                    const lambda = this.parseBraceLambdaExpressionFromConsumedOpen(openBrace, null);
                    lambda.contextualObjectLiteral = objectLiteral;
                    return lambda;
                }
                this.commitTokenCheckpoint(checkpoint);
                return objectLiteral;
            } catch (error) {
                this.restoreTokenCheckpoint(checkpoint);
                if (!(error instanceof ParseError)) {
                    throw error;
                }
            }
        }
        return this.parseBraceLambdaExpressionFromConsumedOpen(openBrace);
    }


    private applyImplicitTailLambdaReturn(statements: Statement[]): Statement[] {
        if (statements.length <= 1) {
            return statements;
        }
        const lastStatement = statements[statements.length - 1];
        if (!(lastStatement instanceof ExprStatement)) {
            return statements;
        }
        const returnStatement = this.attachNodeBounds(
            new ReturnStatement((lastStatement as ExprStatement).expression),
            lastStatement.firstToken ?? (lastStatement as ExprStatement).expression.firstToken,
            lastStatement.lastToken ?? (lastStatement as ExprStatement).expression.lastToken
        );
        return [...statements.slice(0, -1), returnStatement];
    }

    private tryParseArrowFunctionExpression(): ArrowFunctionExpression | null {
        const startOffset = this.tokens.offset;
        let async = false;
        let sync = false;
        let first = this.tokens.peek();
        let arrowParameterToken: Token | undefined;
        if (first?.type === TokenType.IDENTIFIER && first.value === "async" && this.peekToken(1)?.type === TokenType.SYMBOL && (this.peekToken(1)?.value === "(" || this.peekToken(1)?.value === "<")) {
            async = true;
            this.tokens.skip();
            first = this.tokens.peek();
        } else if (first?.type === TokenType.IDENTIFIER && first.value === "sync" && this.peekToken(1)?.type === TokenType.SYMBOL && (this.peekToken(1)?.value === "(" || this.peekToken(1)?.value === "<")) {
            sync = true;
            this.tokens.skip();
            first = this.tokens.peek();
        } else if (first?.type === TokenType.IDENTIFIER && first.value === "async" && this.peekToken(1)?.type === TokenType.IDENTIFIER && this.peekToken(2)?.type === TokenType.SYMBOL && this.peekToken(2)?.value === "=>") {
            async = true;
            this.tokens.skip();
            first = this.tokens.peek();
            arrowParameterToken = first;
        } else if (first?.type === TokenType.IDENTIFIER && first.value === "sync" && this.peekToken(1)?.type === TokenType.IDENTIFIER && this.peekToken(2)?.type === TokenType.SYMBOL && this.peekToken(2)?.value === "=>") {
            sync = true;
            this.tokens.skip();
            first = this.tokens.peek();
            arrowParameterToken = first;
        }
        if (!first) {
            return null;
        }

        if (
            first.type === TokenType.IDENTIFIER &&
            this.peekToken(1)?.type === TokenType.SYMBOL &&
            this.peekToken(1)?.value === "=>"
        ) {
            this.tokens.skip();
            const parameter = this.attachNodeBounds(
                new FunctionParameter(this.buildIdentifierFromToken(first)),
                first,
                first
            );
            this.tokens.skip();
            const body = this.parseArrowFunctionBody();
            return this.attachNodeBounds(
                new ArrowFunctionExpression(
                    body,
                    [parameter],
                    undefined,
                    async || undefined,
                    sync || undefined
                ),
                arrowParameterToken ?? first,
                body.lastToken ?? this.getLastReadToken() ?? arrowParameterToken ?? first
            );
        }

        if (first.type !== TokenType.SYMBOL || (first.value !== "(" && first.value !== "<")) {
            return null;
        }

        const checkpoint = first.value === "<" ? this.beginTokenCheckpoint() : undefined;
        let matched = false;
        try {
            const typeParameters = first.value === "<" ? this.parseTypeParameterList() : undefined;
            const openParen = this.tokens.read();
            if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
                return null;
            }
            const parameters = this.parseFunctionParameters();
            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                return null;
            }
            let returnType: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                this.tokens.skip();
                returnType = this.parseReturnTypeAnnotationNode();
            }
            const arrow = this.tokens.peek();
            if (!(arrow?.type === TokenType.SYMBOL && arrow.value === "=>")) {
                return null;
            }
            this.tokens.skip();
            const body = this.parseArrowFunctionBody();
            const expression = new ArrowFunctionExpression(
                body, parameters, undefined, async || undefined, sync || undefined, returnType
            );
            if (typeParameters?.length) expression.typeParameters = typeParameters;
            matched = true;
            return this.attachNodeBounds(expression, first, body.lastToken ?? this.getLastReadToken() ?? first);
        } catch (error) {
            if (error instanceof ParseError) return null;
            throw error;
        } finally {
            if (checkpoint) {
                if (matched) this.commitTokenCheckpoint(checkpoint);
                else this.restoreTokenCheckpoint(checkpoint);
            }
            if (!matched) this.tokens.offset = startOffset;
        }
    }

    private afterGroup(start: number, close: string): number {
        const open = this.tokens.items[start]!.value;
        let depth = 1;
        for (let i = start + 1; i < this.tokens.items.length; i++) {
            const token = this.tokens.items[i]!;
            if (token.type !== TokenType.SYMBOL) continue;
            if (token.value === open) depth++;
            if (token.value === close && --depth === 0) return i + 1;
        }
        return -1;
    }

    // A brace inside a destructuring target is an object pattern even when
    // { x } or { x = value } could otherwise be a VexaScript brace lambda.
    private startsAssignmentPattern(start: number): boolean {
        const end = this.afterGroup(start, this.tokens.items[start]!.value === "{" ? "}" : "]");
        const token = this.tokens.items[end];
        return token?.type === TokenType.SYMBOL && token.value === "=";
    }

    // Stop before the loop separator. Ordinary expression parsing treats
    // `in` as a binary operator, including after a member or index access.
    private startsForTarget(): boolean {
        let i = this.tokens.offset;
        const first = this.tokens.items[i];
        if (first?.type === TokenType.IDENTIFIER) i++;
        else if (first?.type !== TokenType.SYMBOL || !["{", "[", "("].includes(first.value)) return false;
        while (i >= 0) {
            const token = this.tokens.items[i];
            if (token?.type === TokenType.IDENTIFIER) return token.value === "in" || token.value === "of";
            if (token?.type !== TokenType.SYMBOL) return false;
            if (token.value === "." && this.tokens.items[i + 1]?.type === TokenType.IDENTIFIER) i += 2;
            else if (token.value === "[") i = this.afterGroup(i, "]");
            else if (token.value === "(") i = this.afterGroup(i, ")");
            else if (token.value === "{") i = this.afterGroup(i, "}");
            else return false;
        }
        return false;
    }

    private parseAssignmentPattern(open: Token): Expr {
        this.inAssignmentPattern = true;
        try {
            return open.value === "{" ? this.parseObjectLiteralFromConsumedOpen(open) : this.parseArrayLiteral();
        } finally {
            this.inAssignmentPattern = false;
        }
    }

    private parsePrimary(): Expr {
        if (this.language === "vexa" && this.tokens.peek()?.type === TokenType.TOPIC) {
            const topic = this.tokens.read()!;
            if (!this.pipeTopic) this.fail("Pipeline topic '%' requires an enclosing pipeline", topic);
            this.pipeTopic.used = true;
            return this.buildIdentifierFromToken(topic);
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "@") {
            const annotations = this.parseAnnotations();
            const keyword = this.tokens.read();
            if (keyword?.value !== "class") this.fail("Expected 'class' after decorator", this.tokenAt(keyword));
            const expression = this.parseClassExpression(keyword);
            expression.annotations = annotations;
            return this.attachNodeBounds(expression, annotations[0]?.firstToken, expression.lastToken);
        }
        const token = this.tokens.read();

        if (token?.type === TokenType.SYMBOL && token.value === "...") {
            const argument = this.parseUnary();
            return this.attachNodeBounds(new SpreadExpression(argument), token, argument.lastToken ?? this.getLastReadToken() ?? token);
        }

        if (token?.type === TokenType.SYMBOL && token.value === "(") {
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
                const close = this.tokens.read();
                return this.attachNodeBounds(new MissingExpression(), token, close ?? token);
            }
            const expr = this.parseExpressionOrThrow();
            const close = this.tokens.read();
            if (close?.type !== TokenType.SYMBOL || close.value !== ")") {
                this.fail("Expected ')' after parenthesized expression", this.tokenAt(close));
            }
            return this.attachNonEnumerableToken(expr, "groupCloseToken", close);
        }

        if (token?.type === TokenType.SYMBOL && (token.value === "[" || token.value === "{") &&
            !this.inAssignmentPattern && this.startsAssignmentPattern(this.tokens.offset - 1)) {
            return this.parseAssignmentPattern(token);
        }
        if (token?.type === TokenType.SYMBOL && token.value === "[") {
            return this.parseArrayLiteral();
        }

        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            if (this.matcherPatternDepth > 0 || this.inAssignmentPattern) {
                return this.parseObjectLiteralFromConsumedOpen(token);
            }
            return this.parseBraceExpressionFromConsumedOpen(token);
        }

        if (token?.type === TokenType.NUMBER) {
            const normalizedNumberText = token.value.replace(/_/g, "");
            const explicitInt = normalizedNumberText.endsWith("i");
            if (explicitInt && this.language === "typescript") {
                this.fail("The 'i' integer suffix is only available in VexaScript", this.tokenAt(token));
            }
            if (normalizedNumberText.endsWith("n") || normalizedNumberText.endsWith("N")) {
                const raw = normalizedNumberText.slice(0, -1);
                try {
                    return this.attachNodeBounds(
                        new BigIntLiteral(BigInt(raw)),
                        token,
                        token
                    );
                } catch {
                    this.fail("Invalid bigint literal", this.tokenAt(token));
                }
            }
            if (normalizedNumberText.endsWith("L")) {
                const raw = normalizedNumberText.slice(0, -1);
                try {
                    return this.attachNodeBounds(
                        new LongLiteral(BigInt(raw)),
                        token,
                        token
                    );
                } catch {
                    this.fail("Invalid long literal", this.tokenAt(token));
                }
            }
            const numericText = explicitInt ? normalizedNumberText.slice(0, -1) : normalizedNumberText;
            const numericValue = Number(numericText);
            if (!Number.isFinite(numericValue)) {
                this.fail("Invalid numeric literal", this.tokenAt(token));
            }
            if (explicitInt) {
                return this.attachNodeBounds(
                    new IntLiteral(numericValue | 0, true),
                    token,
                    token
                );
            }
            if (normalizedNumberText.includes(".") || normalizedNumberText.includes("e") || normalizedNumberText.includes("E")) {
                return this.attachNodeBounds(
                    new FloatLiteral(numericValue),
                    token,
                    token
                );
            }
            return this.attachNodeBounds(
                new IntLiteral(numericValue),
                token,
                token
            );
        }

        if (token?.type === TokenType.STRING || token?.type === TokenType.CHARACTER) {
            return this.expressionFromQuotedToken(token);
        }

        if (token?.type === TokenType.REGEXP) {
            const lastSlashIndex = token.value.lastIndexOf("/");
            const pattern = token.value.slice(1, lastSlashIndex);
            const flags = token.value.slice(lastSlashIndex + 1);
            return this.attachNodeBounds(
                new RegExpLiteral(pattern, flags),
                token,
                token
            );
        }

        if (token?.type === TokenType.IDENTIFIER) {
            if (token.value === "val" && this.matcherBindingDepth > 0) {
                const nameToken = this.tokens.read();
                if (nameToken?.type !== TokenType.IDENTIFIER) {
                    this.fail("Expected a binding name after 'val' in matcher pattern", this.tokenAt(nameToken));
                }
                const name = this.buildIdentifierFromToken(nameToken);
                let typeAnnotation: Identifier | undefined;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                    this.tokens.skip();
                    typeAnnotation = this.parseTypeAnnotationNode();
                }
                return this.attachNodeBounds(
                    new MatcherBindingPattern(name, typeAnnotation),
                    token,
                    typeAnnotation?.lastToken ?? name.lastToken ?? nameToken
                );
            }
            if (token.value === "match" && this.language !== "typescript" && this.startsMatchBody()) {
                return this.parseMatchExpression(token);
            }
            if (token.value === "function") {
                return this.parseFunctionExpression(token);
            }
            if (
                token.value === "async" &&
                this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                this.tokens.peek()?.value === "function"
            ) {
                this.tokens.skip();
                return this.parseFunctionExpression(token, true);
            }
            if (
                token.value === "sync" &&
                this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                this.tokens.peek()?.value === "function"
            ) {
                this.tokens.skip();
                return this.parseFunctionExpression(token, false, true);
            }
            if (token.value === "true" || token.value === "false") {
                return this.attachNodeBounds(
                    new BooleanLiteral(token.value === "true"),
                    token,
                    token
                );
            }
            if (token.value === "null") {
                return this.attachNodeBounds(new NullLiteral(), token, token);
            }
            if (token.value === "undefined") {
                return this.attachNodeBounds(new UndefinedLiteral(), token, token);
            }
            if (token.value === "class") {
                return this.parseClassExpression(token);
            }
            if (
                token.value === "this" &&
                this.tokens.peek()?.type === TokenType.SYMBOL &&
                this.tokens.peek()?.value === "@" &&
                this.peekToken(1)?.type === TokenType.IDENTIFIER
            ) {
                this.tokens.skip();
                const label = this.tokens.read()!;
                return this.attachNodeBounds(
                    new Identifier("this", label.value),
                    token,
                    label
                );
            }
            return this.buildIdentifierFromToken(token);
        }

        this.fail("Expected a number literal, string literal, identifier, '(', '[' or '{'", this.tokenAt(token));
    }

    private isMatchArmStart(subjectPattern = false): boolean {
        const startOffset = this.tokens.offset;
        const first = this.tokens.peek();
        if (first?.type === TokenType.IDENTIFIER && (first.value === "else" || first.value === "default")) {
            return true;
        }
        try {
            let explicitWhen = false;
            if (first?.type === TokenType.IDENTIFIER && first.value === "when") {
                explicitWhen = true;
                this.tokens.skip();
            }
            if (subjectPattern) {
                this.parseMatcherPattern(true);
            } else {
                this.parseExpressionOrThrow();
            }
            const delimiter = this.tokens.peek();
            return delimiter?.type === TokenType.SYMBOL && delimiter.value === (explicitWhen ? ":" : "->");
        } catch {
            return false;
        } finally {
            this.tokens.offset = startOffset;
        }
    }

    private collectMatcherBindings(pattern: Expr, value: Expr, declarations: VarStatement[]): void {
        if (pattern instanceof MatcherBindingPattern) {
            declarations.push(new VarStatement(
                "val",
                pattern.name,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                pattern.typeAnnotation,
                value
            ));
            return;
        }
        if (pattern instanceof ObjectLiteral) {
            for (const property of pattern.properties) {
                if (!(property instanceof ObjectProperty) || property.shorthand || property.computed) continue;
                const propertyValue = new MemberExpression(value, property.key, !(property.key instanceof Identifier));
                this.collectMatcherBindings(property.value, propertyValue, declarations);
            }
            return;
        }
        if (!(pattern instanceof ArrayLiteral)) return;
        const wildcardIndex = pattern.elements.findIndex((element) =>
            element instanceof SpreadExpression && element.matcherWildcard === true
        );
        for (let index = 0; index < pattern.elements.length; index += 1) {
            const element = pattern.elements[index]!;
            if (element instanceof ArrayHole || element instanceof SpreadExpression) continue;
            const subjectIndex: Expr = wildcardIndex >= 0 && index > wildcardIndex
                ? new BinaryExpression(
                    "-",
                    new MemberExpression(value, new Identifier("length"), false),
                    new IntLiteral(pattern.elements.length - index)
                )
                : new IntLiteral(index);
            this.collectMatcherBindings(element, new MemberExpression(value, subjectIndex, true), declarations);
        }
    }

    private lowerMatcherBindings(pattern: Expr, subject: Expr, body: Statement): Statement {
        const declarations: VarStatement[] = [];
        this.collectMatcherBindings(pattern, subject, declarations);
        if (declarations.length === 0) return body;
        const statements: Statement[] = [];
        for (const declaration of declarations) statements.push(declaration);
        if (body instanceof BlockStatement) {
            for (const statement of body.body) statements.push(statement);
        } else {
            statements.push(body);
        }
        return new BlockStatement(statements);
    }

    private parseMatchExpression(matchKeyword: Token): Expr {
        let subject: Expr | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
            this.tokens.skip();
            subject = this.parseExpressionOrThrow();
            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after match subject", this.tokenAt(closeParen));
            }
        }

        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' after 'match'", this.tokenAt(openBrace));
        }

        const arms: Array<{
            condition?: Expr;
            body: Statement;
            defaultKeyword?: "else" | "default";
            explicitWhen?: boolean;
            delimiter: "->" | ":";
        }> = [];
        let hasDefault = false;
        let closeBrace: Token | undefined;

        while (this.tokens.hasMore) {
            const next = this.tokens.peek();
            if (next?.type === TokenType.SYMBOL && next.value === "}") {
                closeBrace = this.tokens.read();
                break;
            }
            if (next?.type === TokenType.SYMBOL && next.value === ";") {
                this.tokens.skip();
                continue;
            }
            if (hasDefault) {
                this.fail("The 'else' or 'default' match arm must be last", this.tokenAt(next));
            }

            const armStart = this.tokens.peek();
            let condition: Expr | undefined;
            let defaultKeyword: "else" | "default" | undefined;
            let explicitWhen = false;
            if (
                armStart?.type === TokenType.IDENTIFIER &&
                (armStart.value === "else" || armStart.value === "default")
            ) {
                hasDefault = true;
                defaultKeyword = armStart.value as "else" | "default";
                this.tokens.skip();
            } else {
                if (armStart?.type === TokenType.IDENTIFIER && armStart.value === "when") {
                    explicitWhen = true;
                    this.tokens.skip();
                }
                condition = subject
                    ? this.parseMatcherPattern(true)
                    : this.parseExpressionOrThrow();
            }

            const delimiterToken = this.tokens.read();
            const delimiter = delimiterToken?.type === TokenType.SYMBOL &&
                (delimiterToken.value === "->" || delimiterToken.value === ":")
                ? delimiterToken.value as "->" | ":"
                : undefined;
            if (!delimiter) {
                this.fail("Expected '->' or ':' after match condition", this.tokenAt(delimiterToken));
            }
            if (condition !== undefined && delimiter === "->" && explicitWhen) {
                this.fail("Match arms using '->' must omit 'when'", this.tokenAt(delimiterToken));
            }
            if (condition !== undefined && delimiter === ":" && !explicitWhen) {
                this.fail("Match arms using ':' require 'when'", this.tokenAt(delimiterToken));
            }

            const statements: Statement[] = [];
            const bodyStart = this.tokens.peek();
            if (bodyStart?.type === TokenType.SYMBOL && bodyStart.value === "{") {
                statements.push(this.parseBlockStatement());
            } else {
                while (this.tokens.hasMore) {
                    if (subject) this.subjectMatchArmBodyDepth += 1;
                    let statement: Statement;
                    try {
                        statement = this.parseStatementOrThrow();
                    } finally {
                        if (subject) this.subjectMatchArmBodyDepth -= 1;
                    }
                    statements.push(statement);
                    const previousToken = this.tokens.offset > 0
                        ? this.tokens.items[this.tokens.offset - 1]
                        : undefined;
                    const following = this.tokens.peek();
                    if (
                        following?.type === TokenType.SYMBOL && following.value === "}" ||
                        this.isMatchArmStart(subject !== undefined)
                    ) {
                        break;
                    }
                    this.consumeStatementSeparator("block", previousToken, statement);
                    if (following?.value === ";" && (this.tokens.peek()?.value === "}" || this.isMatchArmStart(subject !== undefined))) {
                        break;
                    }
                }
            }

            if (statements.length === 0) {
                this.fail(`Expected a statement after '${delimiter}'`, this.tokenAt(delimiterToken));
            }
            const body = statements.length === 1
                ? statements[0]!
                : this.attachNodeBounds(
                    new BlockStatement(statements),
                    statements[0]!.firstToken ?? delimiterToken,
                    statements[statements.length - 1]!.lastToken ?? this.getLastReadToken() ?? delimiterToken
                );
            arms.push(condition === undefined
                ? { body, defaultKeyword: defaultKeyword!, delimiter }
                : { condition, body, explicitWhen, delimiter });

            const previousToken = this.tokens.offset > 0
                ? this.tokens.items[this.tokens.offset - 1]
                : undefined;
            const following = this.tokens.peek();
            if (following?.type === TokenType.SYMBOL && following.value === ";") {
                this.tokens.skip();
            } else if (
                !(following?.type === TokenType.SYMBOL && following.value === "}") &&
                !this.isMatchArmStart(subject !== undefined)
            ) {
                this.consumeStatementSeparator("block", previousToken, body);
            }
        }

        if (!closeBrace) {
            this.fail("Expected '}' to close match expression", this.tokenAt(openBrace), "block");
        }
        if (arms.length === 0) {
            this.fail("Expected at least one arm in match expression", this.tokenAt(openBrace));
        }

        let subjectName = subject instanceof Identifier ? subject.name : "__vexa_match_subject";
        if (subject && !(subject instanceof Identifier)) {
            let suffix = 0;
            while (containsIdentifier(subject, subjectName) || arms.some((arm) =>
                (arm.condition && containsIdentifier(arm.condition, subjectName)) || containsIdentifier(arm.body, subjectName))) {
                subjectName = "__vexa_match_subject_" + suffix++;
            }
        }
        const subjectIdentifier = (): Identifier => new Identifier(subjectName);
        let fallback: Statement | undefined;
        let expression: Expr | undefined;
        for (let index = arms.length - 1; index >= 0; index -= 1) {
            const arm = arms[index]!;
            if (arm.condition === undefined) {
                fallback = arm.body;
                continue;
            }
            const loweredCondition = subject
                ? this.buildBinary("is", arm.condition.firstToken ?? matchKeyword, subjectIdentifier(), arm.condition)
                : arm.condition;
            const loweredBody = subject
                ? this.lowerMatcherBindings(arm.condition, subjectIdentifier(), arm.body)
                : arm.body;
            expression = this.attachNodeBounds(
                new IfStatement(loweredCondition, loweredBody, expression ?? fallback),
                loweredCondition.firstToken,
                (expression ?? fallback)?.lastToken ?? this.getLastReadToken() ?? loweredCondition.lastToken
            );
        }
        const loweredExpression = expression ?? new IfStatement(new BooleanLiteral(true), fallback!);
        if (!subject) {
            const lowered = this.attachNodeBounds(loweredExpression, matchKeyword, closeBrace);
            lowered.matchSyntax = { arms };
            return lowered;
        }
        if (subject instanceof Identifier) {
            const lowered = this.attachNodeBounds(loweredExpression, matchKeyword, closeBrace);
            lowered.matchSyntax = { subject, arms };
            return lowered;
        }

        const parameterName = this.attachNodeBounds(subjectIdentifier(), matchKeyword, matchKeyword);
        const parameter = this.attachNodeBounds(new FunctionParameter(parameterName), matchKeyword, matchKeyword);
        const arrow = this.attachNodeBounds(
            new ArrowFunctionExpression(loweredExpression, [parameter]),
            matchKeyword,
            closeBrace
        );
        const call = new CallExpression(arrow, [subject]);
        call.matchSubjectLowering = true;
        const lowered = this.attachNodeBounds(call, matchKeyword, closeBrace);
        lowered.matchSyntax = { subject, arms };
        return lowered;
    }

    private parsePostfix(): Expr {
        return this.parsePostfixFrom(this.parsePrimary());
    }

    private parsePropertyReferencePostfix(receiver: Expr, operator: Token): Expr {
        this.tokens.skip();
        const property = this.tokens.read();
        if (property?.type !== TokenType.IDENTIFIER) {
            this.fail(
                "Expected identifier after '::'",
                this.tokenAt(property?.type === TokenType.END_OF_FILE ? operator : property ?? operator)
            );
        }
        return this.attachNodeBounds(new PropertyReferenceExpression(receiver, this.buildIdentifierFromToken(property)), receiver.firstToken, property);
    }

    private parsePostfixFrom(initialExpr: Expr): Expr {
        let expr = initialExpr;
        let pendingTypeArguments: Identifier[] | undefined;

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();

            if (token?.template) {
                const { argumentOffsets, endOffset, parts } = token.template;
                const argumentsList: Expr[] = [];
                for (const offset of argumentOffsets) {
                    let current = this.tokens.peek();
                    while (current && (current.range.start.offset < offset ||
                        (current.range.start.offset === offset && (current.type !== TokenType.SYMBOL || current.value !== "(")))) {
                        this.tokens.skip();
                        current = this.tokens.peek();
                    }
                    if (current?.range.start.offset !== offset) {
                        this.fail("Expected template interpolation", this.tokenAt(current));
                    }
                    argumentsList.push(this.parsePrimary());
                }
                while ((this.tokens.peek()?.range.start.offset ?? endOffset) < endOffset) {
                    this.tokens.skip();
                }
                expr = this.attachNodeBounds(
                    new CallExpression(expr, argumentsList, pendingTypeArguments, undefined, parts),
                    expr.firstToken,
                    this.getLastReadToken() ?? token
                );
                pendingTypeArguments = undefined;
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "<") {
                const parsedTypeArguments = this.tryParseInvocationTypeArguments();
                if (parsedTypeArguments) {
                    pendingTypeArguments = parsedTypeArguments;
                    continue;
                }
            }

            if (token?.type === TokenType.SYMBOL && token.value === "?." && this.peekToken(1)?.type === TokenType.SYMBOL &&
                (this.peekToken(1)?.value === "(" || this.peekToken(1)?.value === "<")) {
                this.tokens.skip();
                if (this.tokens.peek()?.value === "<") {
                    const typeArguments = this.tryParseInvocationTypeArguments();
                    if (!typeArguments) this.fail("Expected type arguments for optional call", this.tokens.peek());
                    pendingTypeArguments = typeArguments;
                }
                const parsedArguments = this.parseCallArgumentList();
                const args = parsedArguments.args;
                const close = parsedArguments.close;
                expr = this.attachNodeBounds(
                    new CallExpression(expr, args, pendingTypeArguments, true),
                    expr.firstToken,
                    close
                );
                pendingTypeArguments = undefined;
                continue;
            }

            if (
                token?.type === TokenType.SYMBOL && token.value === "?." &&
                this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "{"
            ) {
                this.tokens.skip();
                const tailLambda = this.parseTailLambdaArgument();
                const receiverBlock = new CallExpression(expr, [tailLambda], pendingTypeArguments, true);
                receiverBlock.receiverBlockShorthand = true;
                expr = this.attachNodeBounds(
                    receiverBlock,
                    expr.firstToken,
                    tailLambda.lastToken ?? this.getLastReadToken()
                );
                pendingTypeArguments = undefined;
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "?." && this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "[") {
                this.tokens.skip();
                this.tokens.skip();
                const property = this.parseExpressionOrThrow();
                const close = this.tokens.read();
                if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                    this.fail("Expected ']' after optional computed member access", this.tokenAt(close));
                }

                expr = new MemberExpression(expr, property, true, true);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "::") {
                if (hasLineBreakBetween(expr.lastToken, token)) {
                    break;
                }
                expr = this.parsePropertyReferencePostfix(expr, token);
                continue;
            }

            if (
                token?.type === TokenType.SYMBOL && token.value === "." &&
                this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "{"
            ) {
                this.tokens.skip();
                const tailLambda = this.parseTailLambdaArgument();
                const receiverBlock = new CallExpression(expr, [tailLambda]);
                receiverBlock.receiverBlockShorthand = true;
                expr = this.attachNodeBounds(
                    receiverBlock,
                    expr.firstToken,
                    tailLambda.lastToken ?? this.getLastReadToken()
                );
                continue;
            }

            if (
                token?.type === TokenType.SYMBOL && token.value === "!." &&
                this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "{"
            ) {
                this.tokens.skip();
                const tailLambda = this.parseTailLambdaArgument();
                const nonNullReceiver = this.attachNodeBounds(
                    new NonNullExpression(expr),
                    expr.firstToken,
                    token
                );
                const receiverBlock = new CallExpression(nonNullReceiver, [tailLambda]);
                receiverBlock.receiverBlockShorthand = true;
                expr = this.attachNodeBounds(
                    receiverBlock,
                    expr.firstToken,
                    tailLambda.lastToken ?? this.getLastReadToken()
                );
                continue;
            }

            if (token?.type === TokenType.SYMBOL && (token.value === "." || token.value === "?." || token.value === "!.")) {
                this.tokens.skip();
                const property: Token | undefined = this.tryParsePrivateIdentifierToken() ?? this.tokens.read() ?? undefined;
                if (property?.type !== TokenType.IDENTIFIER) {
                    if (this.canRecoverMissingMemberIdentifier(token, property)) {
                        const errorToken = this.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token);
                        this.errors.push({
                            message: `Expected identifier after '${token.value}'`,
                            ...(errorToken ? { token: errorToken } : {})
                        });
                        if (property && property.type !== TokenType.END_OF_FILE) {
                            this.tokens.offset -= 1;
                        }
                        break;
                    }
                    this.fail(
                        `Expected identifier after '${token.value}'`,
                        this.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token)
                    );
                }

                expr = new MemberExpression(expr, this.buildIdentifierFromToken(property), false, token.value === "?." ? true : undefined, token.value === "!." ? true : undefined);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, property);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "!" && !hasLineBreakBetween(expr.lastToken, token)) {
                this.tokens.skip();
                expr = this.attachNodeBounds(new NonNullExpression(expr), expr.firstToken, token);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "[") {
                if (hasLineBreakBetween(expr.lastToken, token)) {
                    break;
                }
                this.tokens.skip();
                const property = this.parseExpressionOrThrow();
                const close = this.tokens.read();
                if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                    this.fail("Expected ']' after computed member access", this.tokenAt(close));
                }

                expr = new MemberExpression(expr, property, true);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "(") {
                const parsedArguments = this.parseCallArgumentList();
                const args = parsedArguments.args;
                const close = parsedArguments.close;
                expr = this.attachNodeBounds(
                    new CallExpression(expr, args, pendingTypeArguments),
                    expr.firstToken,
                    close
                );
                pendingTypeArguments = undefined;
                continue;
            }

            if ((token?.type === TokenType.STRING || token?.type === TokenType.CHARACTER) &&
                !hasLineBreakBetween(expr.lastToken, token)) {
                this.tokens.skip();
                expr = this.attachNodeBounds(new CallExpression(
                    expr,
                    [
                        this.expressionFromQuotedToken(token)
                    ],
                    pendingTypeArguments
                ), expr.firstToken, token);
                pendingTypeArguments = undefined;
                continue;
            }

            const tailLambdaModifier = token && !hasLineBreakBetween(expr.lastToken, token)
                ? this.tailLambdaModifier()
                : undefined;
            if (
                (token?.type === TokenType.SYMBOL && token.value === "{" && !hasLineBreakBetween(expr.lastToken, token)) ||
                tailLambdaModifier
            ) {
                const tailLambda = this.parseTailLambdaArgument(tailLambdaModifier);
                if (expr instanceof NewExpression) {
                    const newExpression = expr as NewExpression;
                    expr = this.attachNodeBounds(
                        new NewExpression(
                            newExpression.callee,
                            [...(newExpression.args ?? []), tailLambda],
                            newExpression.typeArguments
                        ),
                        newExpression.firstToken,
                        tailLambda.lastToken ?? this.getLastReadToken()
                    );
                    continue;
                }
                if (expr instanceof CallExpression) {
                    const call = expr as CallExpression;
                    const newCall = this.attachNodeBounds(
                        new CallExpression(
                            call.callee,
                            [...call.args, tailLambda],
                            call.typeArguments
                        ),
                        call.firstToken,
                        tailLambda.lastToken ?? this.getLastReadToken()
                    );
                    expr = newCall;
                    continue;
                }
                expr = this.attachNodeBounds(
                    new CallExpression(expr, [tailLambda]),
                    expr.firstToken,
                    tailLambda.lastToken ?? this.getLastReadToken()
                );
                continue;
            }

            if (token?.type === TokenType.SYMBOL && (token.value === "++" || token.value === "--")) {
                if (hasLineBreakBetween(expr.lastToken, token)) {
                    break;
                }
                this.tokens.skip();
                this.checkTopicWrite(expr, token);
                return this.attachNodeBounds(new UpdateExpression(token.value, expr, false), expr.firstToken, token);
            }

            break;
        }

        return expr;
    }

    private parseNewTarget(newKeyword?: Token): {
        callee: Expr;
        arguments?: Expr[];
        typeArguments?: Identifier[];
        lastToken?: Token;
    } {
        let expr: Expr;
        if (newKeyword && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ".") {
            const dotToken = this.tokens.read();
            const propertyToken = this.tokens.read();
            if (propertyToken?.type !== TokenType.IDENTIFIER || propertyToken.value !== "target") {
                this.fail("Expected 'target' after 'new.'", this.tokenAt(propertyToken ?? dotToken));
            }
            const metaObject = this.attachNodeBounds(
                new Identifier("new"),
                newKeyword,
                newKeyword
            );
            expr = this.attachNodeBounds(
                new MemberExpression(metaObject, this.buildIdentifierFromToken(propertyToken), false),
                newKeyword,
                propertyToken
            );
        } else {
            expr = this.parsePrimary();
        }
        let pendingTypeArguments: Identifier[] | undefined;

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();

            if (token?.type === TokenType.SYMBOL && token.value === "<") {
                const parsedTypeArguments = this.tryParseInvocationTypeArguments();
                if (parsedTypeArguments) {
                    pendingTypeArguments = parsedTypeArguments;
                    continue;
                }
            }

            if (token?.type === TokenType.SYMBOL && token.value === "?." && this.peekToken(1)?.type === TokenType.SYMBOL && this.peekToken(1)?.value === "[") {
                this.tokens.skip();
                this.tokens.skip();
                const property = this.parseExpressionOrThrow();
                const close = this.tokens.read();
                if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                    this.fail("Expected ']' after optional computed member access", this.tokenAt(close));
                }

                expr = new MemberExpression(expr, property, true, true);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "::") {
                if (hasLineBreakBetween(expr.lastToken, token)) {
                    break;
                }
                expr = this.parsePropertyReferencePostfix(expr, token);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && (token.value === "." || token.value === "?." || token.value === "!.")) {
                this.tokens.skip();
                const property: Token | undefined = this.tryParsePrivateIdentifierToken() ?? this.tokens.read() ?? undefined;
                if (property?.type !== TokenType.IDENTIFIER) {
                    this.fail(
                        `Expected identifier after '${token.value}'`,
                        this.tokenAt(property?.type === TokenType.END_OF_FILE ? token : property ?? token)
                    );
                }

                expr = new MemberExpression(expr, this.buildIdentifierFromToken(property), false, token.value === "?." ? true : undefined, token.value === "!." ? true : undefined);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, property);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "[") {
                if (hasLineBreakBetween(expr.lastToken, token)) {
                    break;
                }
                this.tokens.skip();
                const property = this.parseExpressionOrThrow();
                const close = this.tokens.read();
                if (close?.type !== TokenType.SYMBOL || close.value !== "]") {
                    this.fail("Expected ']' after computed member access", this.tokenAt(close));
                }

                expr = new MemberExpression(expr, property, true);
                this.attachNodeBounds(expr as MemberExpression, (expr as MemberExpression).object.firstToken, close);
                continue;
            }

            if (token?.type === TokenType.SYMBOL && token.value === "(") {
                const parsedArguments = this.parseCallArgumentList();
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



    private parseCallLambdaArgument(modifier?: "async" | "sync"): ArrowFunctionExpression {
        const shorthand = !modifier && this.peekToken(1)?.type === TokenType.IDENTIFIER && this.peekToken(2)?.value === "}";
        const lambda = this.parseTailLambdaArgument(modifier);
        if (shorthand && lambda.body instanceof Identifier) {
            const identifier = lambda.body;
            lambda.contextualObjectLiteral = new ObjectLiteral([new ObjectProperty(identifier, identifier, undefined, true)]);
        }
        return lambda;
    }

    private looksLikeCallLambdaArgument(): boolean {
        if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "{")) {
            return false;
        }
        const first = this.peekToken(1);
        const second = this.peekToken(2);
        if (this.language === "vexa" && first?.type === TokenType.IDENTIFIER) {
            if (first.value === "it" && !(second?.type === TokenType.SYMBOL && second.value === ":")) return true;
            if (second?.type === TokenType.SYMBOL && second.value === "}") return true;
        }
        let nestedDelimiters = 0;
        for (let index = 1; ; index += 1) {
            const token = this.peekToken(index);
            if (!token || token.type === TokenType.END_OF_FILE) return false;
            if (token.type !== TokenType.SYMBOL) continue;
            if (token.value === "(" || token.value === "[" || token.value === "{") {
                nestedDelimiters += 1;
                continue;
            }
            if (token.value === ")" || token.value === "]" || token.value === "}") {
                if (nestedDelimiters === 0) return false;
                nestedDelimiters -= 1;
                continue;
            }
            if (token.value === "->" && nestedDelimiters === 0) return true;
        }
    }

    /**
     * Parses a named call argument of the form `name: value`. Returns `null`
     * when the upcoming tokens are not a named argument (an identifier directly
     * followed by `:`), so the caller can fall back to a positional argument.
     * A leading `identifier :` is unambiguous in argument position: positional
     * expressions never start that way (ternaries begin with `cond ?`).
     */
    private tryParseNamedArgument(): Expr | null {
        const nameToken = this.tokens.peek();
        const colonToken = this.peekToken(1);
        if (
            nameToken?.type !== TokenType.IDENTIFIER ||
            colonToken?.type !== TokenType.SYMBOL ||
            colonToken.value !== ":"
        ) {
            return null;
        }
        this.tokens.skip();
        this.tokens.skip();
        const value = this.parseAssignment();
        return this.attachNodeBounds(
            new NamedArgument(this.buildIdentifierFromToken(nameToken), value),
            nameToken,
            value.lastToken ?? this.getLastReadToken() ?? nameToken
        );
    }

    private parseCallArgumentList(): { args: Expr[]; close: Token } {
        const open = this.tokens.read();
        if (open?.type !== TokenType.SYMBOL || open.value !== "(") {
            this.fail("Expected '(' before call arguments", this.tokenAt(open));
        }
        const args: Expr[] = [];

        while (this.tokens.hasMore) {
            const next = this.tokens.peek();
            if (next?.type === TokenType.SYMBOL && next.value === ")") {
                break;
            }
            if (next?.type === TokenType.SYMBOL && next.value === ",") {
                const comma = this.tokens.read();
                const errorToken = this.tokenAt(comma);
                this.errors.push({
                    message: "Expected a number literal, string literal, identifier, '(', '[' or '{'",
                    ...(errorToken ? { token: errorToken } : {})
                });
                args.push(this.attachNodeBounds(new MissingExpression(), comma, comma));
                continue;
            }

            if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")")) {
                const namedArgument = this.tryParseNamedArgument();
                if (namedArgument) {
                    args.push(namedArgument);
                } else {
                    const modifier = this.tailLambdaModifier();
                    args.push(
                        modifier || this.looksLikeCallLambdaArgument()
                            ? this.parseCallLambdaArgument(modifier)
                            : this.parseAssignment()
                    );
                }
                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
                        break;
                    }
                    continue;
                }
                break;
            }
        }

        const close = this.tokens.read();
        if (close?.type !== TokenType.SYMBOL || close.value !== ")") {
            this.fail("Expected ')' after call arguments", this.tokenAt(close));
        }
        return { args, close };
    }

    private parseUnary(): Expr {
        const matcherOperator = this.tokens.peek();
        if (
            this.matcherPatternDepth > 0 &&
            matcherOperator?.type === TokenType.SYMBOL &&
            (matcherOperator.value === "<" || matcherOperator.value === "<=" || matcherOperator.value === ">" || matcherOperator.value === ">=")
        ) {
            this.tokens.skip();
            const right = this.parseUnary();
            const missing = this.attachNodeBounds(new MissingExpression(), matcherOperator, matcherOperator);
            const comparison = this.buildBinary(matcherOperator.value as BinaryOperator, matcherOperator, missing, right);
            comparison.matcherRelational = true;
            return comparison;
        }

        if (this.jsx) {
            const token = this.tokens.peek();
            if (token?.type === TokenType.SYMBOL && token.value === "<") {
                return this.parseJsxElementOrFragment();
            }
        } else {
            const angleBracketAssertion = this.tryParseAngleBracketTypeAssertion();
            if (angleBracketAssertion) {
                return angleBracketAssertion;
            }
        }

        const token = this.tokens.peek();
        if (this.language === "vexa" && token?.type === TokenType.IDENTIFIER) {
            switch (token.value) {
                case "if":
                    return this.parseIfStatement();
                case "return":
                    return this.parseReturnStatement();
                case "throw":
                    return this.parseThrowStatement();
                case "continue":
                    return this.parseContinueStatement();
                case "break":
                    return this.parseBreakStatement();
            }
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "new") {
            const newKeyword = this.tokens.read();
            const constructorTarget = this.parseNewTarget(newKeyword);

            const statement: NewExpression = new NewExpression(constructorTarget.callee);

            if (constructorTarget.arguments) {
                statement.args = constructorTarget.arguments;
            }
            if (constructorTarget.typeArguments) {
                statement.typeArguments = constructorTarget.typeArguments;
            }

            const newExpression = this.attachNodeBounds(
                statement,
                newKeyword,
                constructorTarget.lastToken ?? this.getLastReadToken() ?? newKeyword
            );
            return this.parsePostfixFrom(newExpression);
        }
        if (token?.type === TokenType.SYMBOL && (token.value === "++" || token.value === "--")) {
            this.tokens.skip();
            const argument = this.parseUnary();
            this.checkTopicWrite(argument, token);
            return this.attachNodeBounds(new UpdateExpression(token.value, argument, true), token, argument.lastToken ?? this.getLastReadToken());
        }
        if (token?.type === TokenType.SYMBOL && (token.value === "+" || token.value === "-")) {
            this.tokens.skip();
            const argument = this.parseUnary();
            return this.attachNodeBounds(new UnaryExpression(token.value, argument), token, argument.lastToken ?? this.getLastReadToken());
        }
        if (token?.type === TokenType.SYMBOL && (token.value === "!" || token.value === "~")) {
            this.tokens.skip();
            const argument = this.parseUnary();
            return this.attachNodeBounds(new UnaryExpression(token.value, argument), token, argument.lastToken ?? this.getLastReadToken());
        }
        if (
            token?.type === TokenType.IDENTIFIER &&
            (token.value === "typeof" || token.value === "void" || token.value === "delete" || token.value === "await" || token.value === "yield")
        ) {
            this.tokens.skip();
            let operator: UnaryExpression["operator"] = token.value;
            if (token.value === "yield" && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "*") {
                this.tokens.skip();
                operator = "yield*";
            }
            const argument = this.language === "vexa" && (operator === "yield" || operator === "yield*")
                ? this.parseAssignment() : this.parseUnary();
            return this.attachNodeBounds(new UnaryExpression(operator, argument), token, argument.lastToken ?? this.getLastReadToken());
        }
        if (token?.type === TokenType.IDENTIFIER && token.value === "go") {
            const next = this.peekToken(1);
            // `go` is a contextual keyword: it only acts as the no-await operator when an operand
            // follows on the same line (a restricted production, like `yield`). Otherwise it is a
            // plain identifier, so existing code using `go` as a variable keeps working.
            const startsExpression =
                next?.type === TokenType.IDENTIFIER &&
                next.value !== "in" &&
                next.value !== "instanceof" &&
                next.value !== "is" &&
                next.value !== "as" &&
                next.range.start.line === token.range.end.line;
            if (startsExpression) {
                this.tokens.skip();
                const argument = this.parseUnary();
                return this.attachNodeBounds(new UnaryExpression("go", argument), token, argument.lastToken ?? this.getLastReadToken());
            }
        }

        return this.parsePostfix();
    }

    private tryParseAngleBracketTypeAssertion(): AsExpression | null {
        const checkpoint = this.beginTokenCheckpoint();
        const open = this.tokens.peek();
        if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
            this.commitTokenCheckpoint(checkpoint);
            return null;
        }

        this.tokens.skip();
        try {
            const typeAnnotation = this.parseTypeAnnotationNode();
            if (!this.consumeGenericCloseAngle()) {
                this.restoreTokenCheckpoint(checkpoint);
                return null;
            }
            const expression = this.parseUnary();
            this.commitTokenCheckpoint(checkpoint);
            return this.attachNodeBounds(new AsExpression(expression, typeAnnotation), open, expression.lastToken ?? this.getLastReadToken() ?? open);
        } catch (error) {
            this.restoreTokenCheckpoint(checkpoint);
            if (error instanceof ParseError) {
                return null;
            }
            throw error;
        }
    }

    // --- Embedded XML / JSX ---------------------------------------------------

    private parseJsxElementOrFragment(): JsxElement | JsxFragment {
        const open = this.tokens.read(); // '<'

        const next = this.tokens.peek();
        if (next?.type === TokenType.SYMBOL && next.value === ">") {
            this.tokens.skip(); // '>'
            let children: JsxChild[];
            this.jsxOpenTagNames.push(null);
            try {
                children = this.parseJsxChildren();
                if (this.shouldImplicitlyCloseJsxElement(null)) {
                    this.emitError("JSX fragment is missing closing tag </>", open);
                } else {
                    this.consumeJsxClosingTag(null);
                }
            } finally {
                this.jsxOpenTagNames.pop();
            }
            const close = this.getLastReadToken();
            return this.attachNodeBounds(
                new JsxFragment(children),
                open,
                close ?? open
            );
        }

        const parsedName = this.parseJsxName();
        const tagName = parsedName.text;
        const reference = parsedName.reference;
        const attributes = this.parseJsxAttributes();

        const afterAttributes = this.tokens.read();
        if (afterAttributes?.type === TokenType.SYMBOL && afterAttributes.value === "/") {
            const gt = this.tokens.read();
            if (!(gt?.type === TokenType.SYMBOL && gt.value === ">")) {
                this.fail("Expected '>' to close self-closing JSX element", this.tokenAt(gt));
            }
            return this.attachNodeBounds(
                new JsxElement(tagName, attributes, [], true, reference),
                open,
                gt
            );
        }
        if (!(afterAttributes?.type === TokenType.SYMBOL && afterAttributes.value === ">")) {
            this.fail("Expected '>' in JSX opening tag", this.tokenAt(afterAttributes));
        }

        let children: JsxChild[];
        this.jsxOpenTagNames.push(tagName);
        try {
            children = this.parseJsxChildren();
            if (this.shouldImplicitlyCloseJsxElement(tagName)) {
                this.emitError(`JSX element <${tagName}> is missing closing tag </${tagName}>`, open);
            } else {
                this.consumeJsxClosingTag(tagName);
            }
        } finally {
            this.jsxOpenTagNames.pop();
        }
        const close = this.getLastReadToken();
        return this.attachNodeBounds(
            new JsxElement(tagName, attributes, children, false, reference),
            open,
            close ?? open
        );
    }

    private shouldImplicitlyCloseJsxElement(expectedTagName: string | null): boolean {
        const closeLt = this.tokens.peek();
        const slash = this.peekToken(1);
        if (
            !(closeLt?.type === TokenType.SYMBOL && closeLt.value === "<")
            || !(slash?.type === TokenType.SYMBOL && slash.value === "/")
        ) {
            return false;
        }

        const firstName = this.peekToken(2);
        let actualTagName: string | null;
        if (firstName?.type === TokenType.SYMBOL && firstName.value === ">") {
            actualTagName = null;
        } else if (firstName?.type === TokenType.IDENTIFIER) {
            actualTagName = firstName.value;
            let offset = 3;
            while (this.peekToken(offset)?.type === TokenType.SYMBOL && this.peekToken(offset)?.value === ".") {
                const segment = this.peekToken(offset + 1);
                if (segment?.type !== TokenType.IDENTIFIER) return false;
                actualTagName += "." + segment.value;
                offset += 2;
            }
        } else {
            return false;
        }

        if (actualTagName === expectedTagName) return false;
        const currentIndex = this.jsxOpenTagNames.length - 1;
        return this.jsxOpenTagNames.slice(0, currentIndex).includes(actualTagName);
    }

    private consumeJsxClosingTag(expectedTagName: string | null): void {
        const closeLt = this.tokens.read();
        if (!(closeLt?.type === TokenType.SYMBOL && closeLt.value === "<")) {
            this.fail("Expected JSX closing tag", this.tokenAt(closeLt));
        }
        const slash = this.tokens.read();
        if (!(slash?.type === TokenType.SYMBOL && slash.value === "/")) {
            this.fail("Expected '/' in JSX closing tag", this.tokenAt(slash));
        }
        if (expectedTagName !== null) {
            const parsedName = this.parseJsxName();
            const text = parsedName.text;
            if (text !== expectedTagName) {
                this.fail(`JSX closing tag </${text}> does not match opening tag <${expectedTagName}>`, this.tokenAt(closeLt));
            }
        }
        const gt = this.tokens.read();
        if (!(gt?.type === TokenType.SYMBOL && gt.value === ">")) {
            this.fail("Expected '>' to close JSX closing tag", this.tokenAt(gt));
        }
    }

    private parseJsxName(): { text: string; reference?: Expr } {
        const first = this.tokens.read();
        if (first?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected JSX tag name", this.tokenAt(first));
        }
        const segments = [first.value];
        let text = first.value;
        let reference: Expr = this.buildIdentifierFromToken(first);
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ".") {
            this.tokens.skip();
            const part = this.tokens.read();
            if (part?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected identifier after '.' in JSX tag name", this.tokenAt(part));
            }
            segments.push(part.value);
            text += "." + part.value;
            const property = this.buildIdentifierFromToken(part);
            reference = this.attachNodeBounds(
                new MemberExpression(reference, property, false),
                first,
                part
            );
        }
        const isComponent = /^[A-Z]/.test(first.value) || segments.length > 1;
        return isComponent ? { text, reference } : { text };
    }

    private parseJsxAttributes(): JsxAttributeLike[] {
        const attributes: JsxAttributeLike[] = [];
        while (true) {
            const token = this.tokens.peek();
            if (token?.type === TokenType.SYMBOL && (token.value === ">" || token.value === "/")) {
                break;
            }
            if (token?.type === TokenType.SYMBOL && token.value === "{") {
                const openBrace = this.tokens.read();
                const dots = this.tokens.read();
                if (!(dots?.type === TokenType.SYMBOL && dots.value === "...")) {
                    this.fail("Expected '...' in JSX spread attribute", this.tokenAt(dots));
                }
                const expression = this.parseAssignment();
                const closeBrace = this.tokens.read();
                if (!(closeBrace?.type === TokenType.SYMBOL && closeBrace.value === "}")) {
                    this.fail("Expected '}' to close JSX spread attribute", this.tokenAt(closeBrace));
                }
                attributes.push(this.attachNodeBounds(
                    new JsxSpreadAttribute(expression),
                    openBrace,
                    closeBrace
                ));
                continue;
            }
            const nameToken = this.tokens.read();
            if (nameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected JSX attribute name", this.tokenAt(nameToken));
            }
            let value: JsxAttribute["value"];
            let lastToken: Token = nameToken;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                this.tokens.skip();
                const valueToken = this.tokens.peek();
                if (valueToken?.type === TokenType.STRING) {
                    this.tokens.skip();
                    value = this.attachNodeBounds(
                        new StringLiteral(valueToken.value),
                        valueToken,
                        valueToken
                    );
                    lastToken = valueToken;
                } else if (valueToken?.type === TokenType.SYMBOL && valueToken.value === "{") {
                    const container = this.parseJsxExpressionContainer();
                    value = container;
                    lastToken = container.lastToken ?? valueToken;
                } else {
                    this.fail("Expected JSX attribute value", this.tokenAt(valueToken));
                }
            }
            attributes.push(this.attachNodeBounds(
                new JsxAttribute(nameToken.value, value),
                nameToken,
                lastToken
            ));
        }
        return attributes;
    }

    private parseJsxExpressionContainer(): JsxExpressionContainer {
        const open = this.tokens.read(); // '{'
        const emptyClose = this.tokens.peek();
        if (emptyClose?.type === TokenType.SYMBOL && emptyClose.value === "}") {
            this.tokens.skip();
            const expression = this.attachNodeBounds(new UndefinedLiteral(), emptyClose, emptyClose);
            return this.attachNodeBounds(
                new JsxExpressionContainer(expression),
                open,
                emptyClose
            );
        }
        const checkpoint = this.beginTokenCheckpoint();
        try {
            const expression = this.parseAssignment();
            const close = this.tokens.read();
            if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
                this.fail("Expected '}' to close JSX expression", this.tokenAt(close));
            }
            this.commitTokenCheckpoint(checkpoint);
            return this.attachNodeBounds(
                new JsxExpressionContainer(expression),
                open,
                close
            );
        } catch (error) {
            this.restoreTokenCheckpoint(checkpoint);
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "{") {
                const expression = this.parseBraceLambdaExpression(null);
                const close = this.tokens.read();
                if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
                    this.fail("Expected '}' to close JSX expression", this.tokenAt(close));
                }
                return this.attachNodeBounds(
                    new JsxExpressionContainer(expression),
                    open,
                    close
                );
            }
            throw error;
        }
    }

    private isJsxBlockMarker(prefix: "#" | ":" | "/", keyword?: string): boolean {
        const open = this.tokens.peek();
        const marker = this.peekToken(1);
        const name = this.peekToken(2);
        return open?.type === TokenType.SYMBOL
            && open.value === "{"
            && marker?.type === TokenType.SYMBOL
            && marker.value === prefix
            && name?.type === TokenType.IDENTIFIER
            && (keyword === undefined || name.value === keyword);
    }

    private consumeJsxBlockMarker(prefix: "#" | ":" | "/", keyword: string): { open: Token; close: Token } {
        const open = this.tokens.read();
        const marker = this.tokens.read();
        const name = this.tokens.read();
        if (!(open?.type === TokenType.SYMBOL && open.value === "{")
            || !(marker?.type === TokenType.SYMBOL && marker.value === prefix)
            || !(name?.type === TokenType.IDENTIFIER && name.value === keyword)) {
            this.fail(`Expected JSX block marker '{${prefix}${keyword}}'`, this.tokenAt(open));
        }
        const close = this.tokens.read();
        if (!(close?.type === TokenType.SYMBOL && close.value === "}")) {
            this.fail(`Expected '}' to close JSX block marker`, this.tokenAt(close));
        }
        return { open, close };
    }

    private jsxChildrenAsExpression(children: JsxChild[], fallback: Token): Expr {
        if (children.length === 1) {
            const child = children[0]!;
            if (child instanceof JsxExpressionContainer) {
                return child.expression;
            }
            if (child instanceof JsxElement || child instanceof JsxFragment) {
                return child;
            }
        }
        return this.attachNodeBounds(
            new JsxFragment(children),
            children[0]?.firstToken ?? fallback,
            children[children.length - 1]?.lastToken ?? fallback
        );
    }

    private parseJsxForBlock(): JsxExpressionContainer {
        const open = this.tokens.read();
        this.tokens.skip(); // '#'
        this.tokens.skip(); // 'for'
        const iteratorToken = this.tokens.read();
        if (iteratorToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected an iterator name after '{#for'", this.tokenAt(iteratorToken));
        }
        const iterationToken = this.tokens.read();
        if (iterationToken?.type !== TokenType.IDENTIFIER || (iterationToken.value !== "of" && iterationToken.value !== "in")) {
            this.fail("Expected 'of' or 'in' in JSX for block", this.tokenAt(iterationToken));
        }
        const iterable = this.parseAssignment();
        const headerClose = this.tokens.read();
        if (!(headerClose?.type === TokenType.SYMBOL && headerClose.value === "}")) {
            this.fail("Expected '}' to close JSX for block header", this.tokenAt(headerClose));
        }

        const body = this.jsxChildrenAsExpression(this.parseJsxChildren(true), headerClose);
        if (!this.isJsxBlockMarker("/", "for")) {
            this.fail("Expected '{/for}' to close JSX for block", this.tokenAt(this.tokens.peek()));
        }
        const closing = this.consumeJsxBlockMarker("/", "for");
        const comprehension = this.attachNodeBounds(
            new ArrayComprehension(
                this.buildIdentifierFromToken(iteratorToken),
                iterable,
                body,
                iterationToken.value as "in" | "of"
            ),
            open,
            closing.close
        );
        return this.attachNodeBounds(new JsxExpressionContainer(comprehension), open, closing.close);
    }

    private parseJsxIfBlock(): JsxExpressionContainer {
        const open = this.tokens.read();
        this.tokens.skip(); // '#'
        this.tokens.skip(); // 'if'
        const conditions: Expr[] = [this.parseAssignment()];
        const headerClose = this.tokens.read();
        if (!(headerClose?.type === TokenType.SYMBOL && headerClose.value === "}")) {
            this.fail("Expected '}' to close JSX if block header", this.tokenAt(headerClose));
        }

        const branches: Expr[] = [];
        let fallback: Expr = this.attachNodeBounds(new NullLiteral(), headerClose, headerClose);
        while (true) {
            branches.push(this.jsxChildrenAsExpression(this.parseJsxChildren(true), headerClose));
            if (!this.isJsxBlockMarker(":", "else")) {
                break;
            }
            this.tokens.skip(); // '{'
            this.tokens.skip(); // ':'
            this.tokens.skip(); // 'else'
            const next = this.tokens.peek();
            if (next?.type === TokenType.IDENTIFIER && next.value === "if") {
                this.tokens.skip();
                conditions.push(this.parseAssignment());
                const elseIfClose = this.tokens.read();
                if (!(elseIfClose?.type === TokenType.SYMBOL && elseIfClose.value === "}")) {
                    this.fail("Expected '}' to close JSX else-if marker", this.tokenAt(elseIfClose));
                }
                continue;
            }
            const elseClose = this.tokens.read();
            if (!(elseClose?.type === TokenType.SYMBOL && elseClose.value === "}")) {
                this.fail("Expected '}' to close JSX else marker", this.tokenAt(elseClose));
            }
            fallback = this.jsxChildrenAsExpression(this.parseJsxChildren(true), elseClose);
            break;
        }

        if (!this.isJsxBlockMarker("/", "if")) {
            this.fail("Expected '{/if}' to close JSX if block", this.tokenAt(this.tokens.peek()));
        }
        const closing = this.consumeJsxBlockMarker("/", "if");
        let expression = fallback;
        for (let index = conditions.length - 1; index >= 0; index -= 1) {
            expression = this.attachNodeBounds(
                new ConditionalExpression(conditions[index]!, branches[index]!, expression),
                conditions[index]!.firstToken ?? open,
                closing.close
            );
        }
        return this.attachNodeBounds(new JsxExpressionContainer(expression), open, closing.close);
    }

    private parseJsxChildren(stopAtBlockBoundary: boolean = false): JsxChild[] {
        const children: JsxChild[] = [];
        while (true) {
            const token = this.tokens.peek();
            if (!token || token.type === TokenType.END_OF_FILE) {
                this.fail("Unterminated JSX element", this.tokenAt(token));
            }
            if (token.type === TokenType.JSX_TEXT) {
                this.tokens.skip();
                const normalized = normalizeJsxText(token.value);
                if (normalized.length > 0) {
                    children.push(this.attachNodeBounds(
                        new JsxText(normalized),
                        token,
                        token
                    ));
                }
                continue;
            }
            if (token.type === TokenType.SYMBOL && token.value === "{") {
                if (this.isJsxBlockMarker("#", "for")) {
                    children.push(this.parseJsxForBlock());
                    continue;
                }
                if (this.isJsxBlockMarker("#", "if")) {
                    children.push(this.parseJsxIfBlock());
                    continue;
                }
                if (stopAtBlockBoundary && (this.isJsxBlockMarker(":") || this.isJsxBlockMarker("/"))) {
                    break;
                }
                const after = this.peekToken(1);
                if (after?.type === TokenType.SYMBOL && after.value === "}") {
                    // Empty/comment-only expression container: `{}` or `{/* ... */}`.
                    this.tokens.skip();
                    this.tokens.skip();
                    continue;
                }
                children.push(this.parseJsxExpressionContainer());
                continue;
            }
            if (token.type === TokenType.SYMBOL && token.value === "<") {
                const after = this.peekToken(1);
                if (after?.type === TokenType.SYMBOL && after.value === "/") {
                    break;
                }
                children.push(this.parseJsxElementOrFragment());
                continue;
            }
            this.fail("Unexpected token in JSX children", this.tokenAt(token));
        }
        return children;
    }

    /**
     * Attempts to parse a generic receiver's type argument list for an extension
     * declaration, e.g. the `<T>` in `fun <T> Array<T>.demo()` or
     * `val <T> Array<T>.doubledLength => ...`. Only succeeds when the `<...>`
     * group is immediately followed by a `.` (the extension-member dot), so it
     * never consumes the type parameter list of a regular generic function such
     * as `fun foo<T>()`. Returns the parsed type arguments, or `null` (restoring
     * the token position) when the lookahead does not match.
     */
    private tryParseReceiverTypeArguments(): Identifier[] | null {
        const checkpoint = this.beginTokenCheckpoint();
        const open = this.tokens.peek();
        if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
            this.commitTokenCheckpoint(checkpoint);
            return null;
        }

        this.tokens.skip();
        const typeArguments: Identifier[] = [];
        try {
            while (this.tokens.hasMore) {
                typeArguments.push(this.parseTypeAnnotationNode());
                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
                    continue;
                }
                if (this.consumeGenericCloseAngle()) {
                    break;
                }
                this.restoreTokenCheckpoint(checkpoint);
                return null;
            }
        } catch (error) {
            this.restoreTokenCheckpoint(checkpoint);
            if (error instanceof ParseError) {
                return null;
            }
            throw error;
        }

        const next = this.tokens.peek();
        if (!(next?.type === TokenType.SYMBOL && next.value === ".")) {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        this.commitTokenCheckpoint(checkpoint);
        return typeArguments;
    }

    private tryParseInvocationTypeArguments(): Identifier[] | null {
        const checkpoint = this.beginTokenCheckpoint();
        const open = this.tokens.peek();
        if (!(open?.type === TokenType.SYMBOL && open.value === "<")) {
            this.commitTokenCheckpoint(checkpoint);
            return null;
        }

        this.tokens.skip();
        const typeArguments: Identifier[] = [];

        try {
            while (this.tokens.hasMore) {
                typeArguments.push(this.parseTypeAnnotationNode());

                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
                    continue;
                }
                if (this.consumeGenericCloseAngle()) {
                    break;
                }
                this.restoreTokenCheckpoint(checkpoint);
                return null;
            }
        } catch (error) {
            this.restoreTokenCheckpoint(checkpoint);
            if (error instanceof ParseError) {
                return null;
            }
            throw error;
        }

        const next = this.tokens.peek();
        if (!next?.template && !(next?.type === TokenType.SYMBOL && next.value === "(")) {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        }

        this.commitTokenCheckpoint(checkpoint);
        return typeArguments;
    }

    private parseAsExpression(): Expr {
        let expression = this.parseBinaryExpression();
        while (
            this.tokens.peek()?.type === TokenType.IDENTIFIER
            && (this.tokens.peek()?.value === "as" || this.tokens.peek()?.value === "satisfies")
        ) {
            const operator = this.tokens.peek()?.value;
            this.tokens.skip();
            const typeAnnotation = this.parseTypeAnnotationNode();
            expression = operator === "satisfies"
                ? this.attachNodeBounds(new SatisfiesExpression(expression, typeAnnotation), expression.firstToken, typeAnnotation.lastToken ?? this.getLastReadToken())
                : this.attachNodeBounds(new AsExpression(expression, typeAnnotation), expression.firstToken, typeAnnotation.lastToken ?? this.getLastReadToken());
        }
        return expression;
    }

    private checkTopicWrite(target: Expr, operator: Token): void {
        if (target instanceof Identifier && target.name === "%") {
            this.fail("Cannot assign to pipeline topic '%'", operator);
        } else if (target instanceof ArrayLiteral) {
            for (const element of target.elements) this.checkTopicWrite(element, operator);
        } else if (target instanceof ObjectLiteral) {
            for (const property of target.properties) {
                this.checkTopicWrite(property instanceof ObjectProperty ? property.value : property.argument, operator);
            }
        } else if (target instanceof SpreadExpression) {
            this.checkTopicWrite(target.argument, operator);
        }
    }

    private parsePipelineBody(pipe: Token): Expr {
        const outer = this.pipeTopic;
        const topic = { used: false };
        this.pipeTopic = topic;
        try {
            const start = this.tokens.peek();
            if (start?.type === TokenType.IDENTIFIER && start.value === "yield") {
                this.fail("Parenthesize the pipeline body", start);
            }
            const body = this.parseAsExpression();
            const next = this.tokens.peek();
            if (next?.type === TokenType.SYMBOL && (next.value === "?" || next.value === "=>" ||
                ASSIGNMENT_OPERATORS.includes(next.value as AssignmentOperator))) {
                this.fail("Parenthesize the pipeline body", next);
            }
            if (!topic.used) this.fail("Pipeline body must use topic '%'", pipe);
            return body;
        } finally {
            this.pipeTopic = outer;
        }
    }

    private parseConditional(allowChain: boolean): Expr {
        let test = this.parseAsExpression();
        while (this.language === "vexa") {
            const next = this.tokens.peek();
            if (next?.type !== TokenType.SYMBOL) break;
            if (allowChain && next.value === "..") {
                test = this.parseChainExpression(test);
                if (this.tokens.peek()?.value !== "|>") return test;
            } else if (next.value !== "|>") {
                break;
            }
            const pipe = this.tokens.read()!;
            test = this.buildBinary("|>", pipe, test, this.parsePipelineBody(pipe));
        }
        const maybeQuestion = this.tokens.peek();
        if (!(maybeQuestion?.type === TokenType.SYMBOL && maybeQuestion.value === "?")) {
            return test;
        }

        this.tokens.skip();
        const consequent = this.parseAssignment();
        const colon = this.tokens.read();
        if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
            this.fail("Expected ':' in conditional expression", this.tokenAt(colon));
        }
        const alternate = this.parseAssignment();

        return this.attachNodeBounds(new ConditionalExpression(test, consequent, alternate), test.firstToken, alternate.lastToken ?? this.getLastReadToken());
    }

    private parseCommaExpression(): Expr {
        const first = this.parseAssignment();
        const expressions: Expr[] = [first];

        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ",") {
            this.tokens.skip();
            expressions.push(this.parseAssignment());
        }

        if (expressions.length === 1) {
            return first;
        }

        return this.attachNodeBounds(new CommaExpression(expressions), first.firstToken, expressions[expressions.length - 1]?.lastToken ?? this.getLastReadToken());
    }

    private parseAssignment(allowChain: boolean = true): Expr {
        const arrowFunction = this.tryParseArrowFunctionExpression();
        if (arrowFunction) {
            return arrowFunction;
        }

        const left = this.parseConditional(allowChain);
        const token = this.tokens.peek();

        if (token?.type === TokenType.SYMBOL && ASSIGNMENT_OPERATORS.includes(token.value as AssignmentOperator)) {
            this.checkTopicWrite(left, token);
            this.tokens.skip();
            const right = this.parseAssignment();
            return this.attachNodeBounds(new AssignmentExpression(token.value as AssignmentOperator, left, right), left.firstToken, right.lastToken ?? this.getLastReadToken());
        }

        return left;
    }

    private parseChainExpression(receiver: Expr): ChainExpression {
        const operations: Expr[] = [];
        while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "..") {
            const chainToken = this.tokens.read()!;
            const property = this.tryParsePrivateIdentifierToken() ?? this.tokens.read();
            if (property?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected identifier after '..'", this.tokenAt(property ?? chainToken));
            }
            const member = this.attachNodeBounds(new MemberExpression(receiver, this.buildIdentifierFromToken(property), false), chainToken, property);
            let operation = this.parsePostfixFrom(member);
            const assignmentToken = this.tokens.peek();
            if (
                assignmentToken?.type === TokenType.SYMBOL &&
                ASSIGNMENT_OPERATORS.includes(assignmentToken.value as AssignmentOperator)
            ) {
                this.tokens.skip();
                const right = this.parseAssignment(false);
                operation = this.attachNodeBounds(new AssignmentExpression(assignmentToken.value as AssignmentOperator, operation, right), chainToken, right.lastToken ?? this.getLastReadToken());
            }
            operations.push(operation);
        }
        return this.attachNodeBounds(new ChainExpression(receiver, operations), receiver.firstToken, operations[operations.length - 1]?.lastToken ?? receiver.lastToken);
    }

    /**
     * Attempts to parse the head of an extension property declaration:
     * `<Receiver>[<TypeArgs>].<name>[: Type]`. Returns `null` (restoring the
     * token position) when the upcoming tokens are a regular variable
     * declaration. Any leading type parameters (`val <T> ...`) must be consumed
     * by the caller before invoking this method.
     */
    private tryParseExtensionPropertyHead(): {
        receiverType: Identifier;
        receiverTypeArguments?: Identifier[];
        name: Identifier;
        typeAnnotation?: Identifier;
    } | null {
        const checkpoint = this.beginTokenCheckpoint();
        const restore = (): null => {
            this.restoreTokenCheckpoint(checkpoint);
            return null;
        };

        const receiverToken = this.tokens.peek();
        if (receiverToken?.type !== TokenType.IDENTIFIER) {
            this.commitTokenCheckpoint(checkpoint);
            return null;
        }
        this.tokens.skip();

        const parsedReceiverType = this.parseReceiverTypeSuffix(receiverToken);

        let receiverTypeArguments: Identifier[] | undefined;
        if (!parsedReceiverType && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "<") {
            const parsed = this.tryParseReceiverTypeArguments();
            if (!parsed) {
                return restore();
            }
            receiverTypeArguments = parsed;
        }

        const dot = this.tokens.peek();
        if (!(dot?.type === TokenType.SYMBOL && dot.value === ".")) {
            return restore();
        }
        this.tokens.skip();

        const nameToken = this.tokens.read();
        if (nameToken?.type !== TokenType.IDENTIFIER) {
            return restore();
        }

        let typeAnnotation: Identifier | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
            this.tokens.skip();
            try {
                typeAnnotation = this.parseTypeAnnotationNode();
            } catch (error) {
                if (error instanceof ParseError) {
                    return restore();
                }
                throw error;
            }
        }

        this.commitTokenCheckpoint(checkpoint);
        const receiverType = parsedReceiverType?.receiverType ?? this.buildIdentifierFromToken(receiverToken);
        const effectiveReceiverTypeArguments = parsedReceiverType?.receiverTypeArguments ?? receiverTypeArguments;
        return {
            receiverType,
            ...(effectiveReceiverTypeArguments ? { receiverTypeArguments: effectiveReceiverTypeArguments } : {}),
            name: this.buildIdentifierFromToken(nameToken),
            ...(typeAnnotation ? { typeAnnotation } : {})
        };
    }

    private parseExtensionPropertyAccessorBlock(
        propertyName: Identifier,
        typeAnnotation: Identifier | undefined
    ): ClassMethodMember[] {
        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start extension property accessor block", this.tokenAt(openBrace));
        }

        const accessors: ClassMethodMember[] = [];
        while (this.tokens.hasMore) {
            const peekToken = this.tokens.peek();
            if (peekToken?.type === TokenType.SYMBOL && peekToken.value === "}") {
                break;
            }
            if (peekToken?.type === TokenType.SYMBOL && peekToken.value === ";") {
                this.tokens.skip();
                continue;
            }

            const accessorKeyword = this.tokens.read();
            if (
                accessorKeyword?.type !== TokenType.IDENTIFIER ||
                (accessorKeyword.value !== "get" && accessorKeyword.value !== "set")
            ) {
                this.fail("Expected 'get' or 'set' inside extension property accessor block", this.tokenAt(accessorKeyword));
            }

            if (accessorKeyword.value === "get") {
                const getterBody = this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=>"
                    ? this.parseExpressionBodyAsBlock()
                    : this.parseBlockStatement();
                const getter: ClassMethodMember = new ClassMethodMember(getterBody, propertyName, [], undefined, "get");
                if (typeAnnotation) {
                    getter.returnType = typeAnnotation;
                }
                this.attachNonEnumerableToken(getter, "accessorToken", accessorKeyword);
                accessors.push(this.attachNodeBounds(getter, accessorKeyword, this.getLastReadToken() ?? accessorKeyword));
            } else {
                let setterParameter: FunctionParameter;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                    this.tokens.skip();
                    const parameterToken = this.tokens.read();
                    if (parameterToken?.type !== TokenType.IDENTIFIER) {
                        this.fail("Expected setter parameter name", this.tokenAt(parameterToken));
                    }
                    let parameterType: Identifier | undefined = typeAnnotation;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                        this.tokens.skip();
                        parameterType = this.parseTypeAnnotationNode();
                    }
                    const closeParen = this.tokens.read();
                    if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                        this.fail("Expected ')' after setter parameter", this.tokenAt(closeParen));
                    }
                    const parameterName = this.buildIdentifierFromToken(parameterToken);
                    setterParameter = this.attachNodeBounds(
                        new FunctionParameter(parameterName),
                        parameterToken,
                        this.getLastReadToken() ?? parameterToken
                    );
                    if (parameterType) {
                        setterParameter.typeAnnotation = parameterType;
                    }
                } else {
                    const newValueIdentifier = this.attachNodeBounds(
                        new Identifier("newValue"),
                        accessorKeyword,
                        accessorKeyword
                    );
                    setterParameter = this.attachNodeBounds(
                        new FunctionParameter(newValueIdentifier),
                        accessorKeyword,
                        accessorKeyword
                    );
                    if (typeAnnotation) {
                        setterParameter.typeAnnotation = typeAnnotation;
                    }
                }

                const setterBody = this.parseBlockStatement();
                const setter: ClassMethodMember = new ClassMethodMember(setterBody, propertyName, [setterParameter], undefined, "set");
                this.attachNonEnumerableToken(setter, "accessorToken", accessorKeyword);
                accessors.push(this.attachNodeBounds(setter, accessorKeyword, this.getLastReadToken() ?? accessorKeyword));
            }

            this.consumeStatementSeparator("block", this.getLastReadToken());
        }

        const closeBrace = this.tokens.read();
        if (closeBrace?.type !== TokenType.SYMBOL || closeBrace.value !== "}") {
            this.fail("Expected '}' to close extension property accessor block", this.tokenAt(this.tokens.peek()));
        }

        if (accessors.length === 0) {
            this.fail("Accessor block must contain at least one 'get' or 'set'", this.tokenAt(closeBrace));
        }

        return accessors;
    }

    private parseVarStatement(): VarStatement {
        const declarationKeyword = this.tokens.read();
        if (
            declarationKeyword?.type !== TokenType.IDENTIFIER ||
            !VARIABLE_DECLARATION_KEYWORDS.includes(declarationKeyword.value as VariableDeclarationKind)
        ) {
            this.fail("Expected variable declaration statement", this.tokenAt(declarationKeyword));
        }

        let uncheckedInitialization = false;
        if (
            declarationKeyword.value === "var" &&
            this.tokens.peek()?.type === TokenType.SYMBOL &&
            this.tokens.peek()?.value === "!"
        ) {
            this.tokens.skip();
            uncheckedInitialization = true;
        }

        // Leading type parameters introduce a generic extension property, e.g.
        // `val <T> Array<T>.doubledLength => length * 2`. A regular variable
        // declaration can never begin with `<`, so their presence forces the
        // extension-property form.
        const leadingTypeParameters = this.parseTypeParameterList();
        const extensionHead = this.tryParseExtensionPropertyHead();
        if (extensionHead) {
            const statement: VarStatement = new VarStatement(declarationKeyword.value as VariableDeclarationKind, extensionHead.name, undefined, undefined, extensionHead.receiverType);
            const receiverTypeArguments: Identifier[] | undefined = extensionHead.receiverTypeArguments;
            if (receiverTypeArguments && receiverTypeArguments.length > 0) {
                statement.receiverTypeArguments = receiverTypeArguments;
            }
            if (leadingTypeParameters.length > 0) {
                statement.typeParameters = leadingTypeParameters;
            }
            if (extensionHead.typeAnnotation) {
                statement.typeAnnotation = extensionHead.typeAnnotation;
            }

            const nextToken = this.tokens.peek();
            if (nextToken?.type === TokenType.SYMBOL && nextToken.value === "=>") {
                const initializer = this.parseExpressionBodyAsBlock().body[0];
                if (!(initializer instanceof ReturnStatement) || !initializer.expression) {
                    this.fail("Expected expression body after '=>'", this.tokenAt(nextToken));
                }
                statement.initializer = (initializer as ReturnStatement).expression!;
                return this.attachNodeBounds(
                    statement,
                    declarationKeyword,
                    statement.initializer?.lastToken ?? this.getLastReadToken() ?? declarationKeyword
                );
            }
            if (nextToken?.type === TokenType.SYMBOL && nextToken.value === "{") {
                statement.accessors = this.parseExtensionPropertyAccessorBlock(extensionHead.name, extensionHead.typeAnnotation);
                return this.attachNodeBounds(
                    statement,
                    declarationKeyword,
                    this.getLastReadToken() ?? declarationKeyword
                );
            }
            this.fail("Expected '=>' or '{' after extension property declaration", this.tokenAt(nextToken));
        }
        if (leadingTypeParameters.length > 0) {
            this.fail("Expected an extension property declaration after type parameters", this.tokenAt());
        }

        const declarations: VarDeclarator[] = [];

        while (this.tokens.hasMore) {
            declarations.push(this.parseVarDeclarator());

            const separator = this.tokens.peek();
            if (!(separator?.type === TokenType.SYMBOL && separator.value === ",")) {
                break;
            }
            this.tokens.skip();
        }

        if (declarations.length === 0) {
            this.fail("Expected identifier after variable declaration keyword", this.tokenAt());
        }

        const firstDeclaration = declarations[0] as VarDeclarator;

        const statement: VarStatement = new VarStatement(declarationKeyword.value as VariableDeclarationKind, firstDeclaration.name);
        if (uncheckedInitialization) {
            statement.uncheckedInitialization = true;
        }
        if (firstDeclaration.typeAnnotation) {
            statement.typeAnnotation = firstDeclaration.typeAnnotation;
        }
        if (firstDeclaration.initializer) {
            statement.initializer = firstDeclaration.initializer;
        }
        if (firstDeclaration.delegate) {
            statement.delegate = firstDeclaration.delegate;
        }
        if (declarations.length > 1) {
            statement.declarations = declarations;
        }
        return this.attachNodeBounds(statement, declarationKeyword, this.getLastReadToken() ?? declarationKeyword);
    }

    private parseVarDeclarator(): VarDeclarator {
        const firstToken = this.tokens.peek();
        const name = this.parseBindingName();

        let typeAnnotation: Identifier | undefined;
        const maybeColon = this.tokens.peek();
        if (maybeColon?.type === TokenType.SYMBOL && maybeColon.value === ":") {
            this.tokens.skip();
            typeAnnotation = this.parseTypeAnnotationNode();
        }

        let initializer: Expr | undefined;
        let delegate: Expr | undefined;
        const maybeEqualsOrBy = this.tokens.peek();
        if (maybeEqualsOrBy?.type === TokenType.SYMBOL && maybeEqualsOrBy.value === "=") {
            this.tokens.skip();
            initializer = this.parseAssignment();
        } else if (maybeEqualsOrBy?.type === TokenType.IDENTIFIER && maybeEqualsOrBy.value === "by") {
            this.tokens.skip();
            delegate = this.parseAssignment();
        }

        const declarator: VarDeclarator = new VarDeclarator(name);
        if (typeAnnotation) {
            declarator.typeAnnotation = typeAnnotation;
        }
        if (initializer) {
            declarator.initializer = initializer;
        }
        if (delegate) {
            declarator.delegate = delegate;
        }

        return this.attachNodeBounds(declarator, firstToken, this.getLastReadToken() ?? firstToken);
    }

    private parseBindingName(): BindingName {
        const token = this.tokens.peek();
        if (token?.type === TokenType.IDENTIFIER) {
            this.tokens.skip();
            return this.buildIdentifierFromToken(token);
        }
        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            return this.parseObjectBindingPattern();
        }
        if (token?.type === TokenType.SYMBOL && token.value === "[") {
            return this.parseArrayBindingPattern();
        }
        this.fail("Expected identifier in variable declaration", this.tokenAt(token));
    }

    private parseBindingElement(allowPropertyName: boolean): BindingElement {
        const firstToken = this.tokens.peek();
        let rest = false;
        let shorthand = false;
        if (firstToken?.type === TokenType.SYMBOL && firstToken.value === "...") {
            this.tokens.skip();
            rest = true;
        }
        let propertyName: BindingElement["propertyName"];
        let name: BindingName;
        let computed = false;
        if (allowPropertyName && !rest) {
            const property = this.parseObjectLiteralKey();
            computed = property.computed;
            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ":") {
                this.tokens.skip();
                propertyName = property.key;
                name = this.parseBindingName();
            } else if (!computed && property.key instanceof Identifier) {
                name = property.key;
                shorthand = true;
            } else {
                this.fail("Expected ':' after property name in binding pattern", this.tokenAt(separator));
            }
        } else {
            name = this.parseBindingName();
            shorthand = allowPropertyName && name instanceof Identifier;
        }
        let typeAnnotation: Identifier | undefined;
        const typeSeparator = allowPropertyName ? "::" : ":";
        if (!rest && this.language === "vexa" && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === typeSeparator) {
            this.tokens.skip();
            typeAnnotation = this.parseTypeAnnotationNode();
        }
        let initializer: Expr | undefined;
        if (!rest && this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
            this.tokens.skip();
            initializer = this.parseAssignment();
        }
        const element: BindingElement = new BindingElement(name);
        if (propertyName) element.propertyName = propertyName;
        if (computed) element.computed = true;
        if (typeAnnotation) element.typeAnnotation = typeAnnotation;
        if (shorthand) element.shorthand = true;
        if (rest) element.rest = true;
        if (initializer) element.initializer = initializer;
        return this.attachNodeBounds(element, firstToken, this.getLastReadToken() ?? firstToken);
    }

    private parseObjectBindingPattern(): ObjectBindingPattern {
        const open = this.tokens.read();
        const elements: BindingElement[] = [];
        while (this.tokens.hasMore && !(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "}")) {
            elements.push(this.parseBindingElement(true));
            if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ",")) break;
            this.tokens.skip();
        }
        const close = this.tokens.read();
        if (!(close?.type === TokenType.SYMBOL && close.value === "}")) this.fail("Expected '}' after object binding pattern", this.tokenAt(close));
        return this.attachNodeBounds(new ObjectBindingPattern(elements), open, close);
    }

    private parseArrayBindingPattern(): ArrayBindingPattern {
        const open = this.tokens.read();
        const elements: (BindingElement | BindingHole)[] = [];
        while (this.tokens.hasMore && !(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "]")) {
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ",") {
                const comma = this.tokens.read();
                elements.push(this.attachNodeBounds(new BindingHole(), comma, comma));
                continue;
            }
            elements.push(this.parseBindingElement(false));
            if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ",")) break;
            this.tokens.skip();
        }
        const close = this.tokens.read();
        if (!(close?.type === TokenType.SYMBOL && close.value === "]")) this.fail("Expected ']' after array binding pattern", this.tokenAt(close));
        return this.attachNodeBounds(new ArrayBindingPattern(elements), open, close);
    }


    private hasNamedDefaultFunctionDeclaration(): boolean {
        let offset = 0;
        const first = this.peekToken(offset);
        if (first?.type === TokenType.IDENTIFIER && (first.value === "async" || first.value === "sync")) {
            offset += 1;
        }
        const functionKeyword = this.peekToken(offset);
        if (!(functionKeyword?.type === TokenType.IDENTIFIER && functionKeyword.value === "function")) {
            return false;
        }
        offset += 1;
        if (this.peekToken(offset)?.type === TokenType.SYMBOL && this.peekToken(offset)?.value === "*") {
            offset += 1;
        }
        return this.peekToken(offset)?.type === TokenType.IDENTIFIER;
    }

    private hasNamedDefaultClassDeclaration(): boolean {
        let offset = 0;
        const first = this.peekToken(offset);
        if (first?.type === TokenType.IDENTIFIER && first.value === "abstract") {
            offset += 1;
        }
        const classKeyword = this.peekToken(offset);
        if (!(classKeyword?.type === TokenType.IDENTIFIER && classKeyword.value === "class")) {
            return false;
        }
        const nameToken = this.peekToken(offset + 1);
        return nameToken?.type === TokenType.IDENTIFIER
            && nameToken.value !== "extends"
            && nameToken.value !== "implements";
    }

    private parseExportStatement(): ExportStatement {
        const exportKeyword = this.tokens.read();
        if (exportKeyword?.type !== TokenType.IDENTIFIER || exportKeyword.value !== "export") {
            this.fail("Expected 'export' statement", this.tokenAt(exportKeyword));
        }

        let typeOnly = false;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "type") {
            const afterType = this.tokens.items[this.tokens.offset + 1];
            if (afterType?.type === TokenType.SYMBOL && (afterType.value === "{" || afterType.value === "*")) {
                this.tokens.skip();
                typeOnly = true;
            }
        }

        if (!typeOnly && this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "as") {
            const asKeyword = this.tokens.read();
            const namespaceKeyword = this.tokens.read();
            if (namespaceKeyword?.type !== TokenType.IDENTIFIER || namespaceKeyword.value !== "namespace") {
                this.fail("Expected 'namespace' after 'export as'", this.tokenAt(namespaceKeyword));
            }
            const nameToken = this.tokens.read();
            if (nameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected namespace name after 'export as namespace'", this.tokenAt(nameToken));
            }
            const namespaceExport = this.buildIdentifierFromToken(nameToken);
            return this.attachNodeBounds(
                new ExportStatement(undefined, namespaceExport),
                exportKeyword,
                namespaceExport.lastToken ?? asKeyword ?? exportKeyword
            );
        }

        if (!typeOnly && this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "default") {
            this.tokens.skip();
            const next = this.tokens.peek();
            let declaration: Statement;
            if (next?.value === "@") {
                declaration = this.parseAnnotatedStatement(true);
            } else if (
                next?.type === TokenType.IDENTIFIER &&
                (this.isFunctionDeclarationKeyword(next.value) || this.isAsyncFunctionDeclarationStart() || this.isSyncFunctionDeclarationStart()) &&
                this.hasNamedDefaultFunctionDeclaration()
            ) {
                declaration = this.parseFunctionStatement();
            } else if (
                next?.type === TokenType.IDENTIFIER &&
                (next.value === "class" || this.isAbstractClassStart()) &&
                this.hasNamedDefaultClassDeclaration()
            ) {
                declaration = this.parseClassStatement();
            } else {
                const expression = this.parseExpressionOrThrow();
                declaration = this.attachNodeBounds(new ExprStatement(expression), expression.firstToken, expression.lastToken);
            }
            return this.attachNodeBounds(new ExportStatement(declaration, undefined, undefined, undefined, undefined, true), exportKeyword, declaration.lastToken ?? this.getLastReadToken() ?? exportKeyword);
        }

        const next = this.tokens.peek();
        if (next?.type === TokenType.SYMBOL && next.value === "*") {
            this.tokens.skip();
            let namespaceExport: Identifier | undefined;
            if (!typeOnly && this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "as") {
                this.tokens.skip();
                const nameToken = this.tokens.read();
                if (nameToken?.type !== TokenType.IDENTIFIER) {
                    this.fail("Expected namespace export name after 'export * as'", this.tokenAt(nameToken));
                }
                namespaceExport = this.buildIdentifierFromToken(nameToken);
            }
            const fromKeyword = this.tokens.read();
            if (fromKeyword?.type !== TokenType.IDENTIFIER || fromKeyword.value !== "from") {
                this.fail("Expected 'from' after export '*'", this.tokenAt(fromKeyword));
            }
            const sourceToken = this.tokens.read();
            if (sourceToken?.type !== TokenType.STRING) {
                this.fail("Expected string literal module path in export statement", this.tokenAt(sourceToken));
            }
            const from = this.attachNodeBounds(new StringLiteral(sourceToken.value), sourceToken, sourceToken);
            const statement: ExportStatement = new ExportStatement(undefined, undefined, undefined, from, true);
            if (namespaceExport) {
                statement.namespaceExport = namespaceExport;
            }
            if (typeOnly) {
                statement.typeOnly = true;
            }
            return this.attachNodeBounds(statement, exportKeyword, sourceToken);
        }

        if (next?.type === TokenType.SYMBOL && next.value === "{") {
            const specifiers = this.parseExportSpecifierList();
            let from: StringLiteral | undefined;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "from") {
                this.tokens.skip();
                const sourceToken = this.tokens.read();
                if (sourceToken?.type !== TokenType.STRING) {
                    this.fail("Expected string literal module path in export statement", this.tokenAt(sourceToken));
                }
                from = this.attachNodeBounds(new StringLiteral(sourceToken.value), sourceToken, sourceToken);
            }
            const statement: ExportStatement = new ExportStatement(undefined, undefined, specifiers);
            if (from) {
                statement.from = from;
            }
            if (typeOnly) {
                statement.typeOnly = true;
            }
            return this.attachNodeBounds(statement, exportKeyword, from?.lastToken ?? this.getLastReadToken() ?? exportKeyword);
        }

        let declaration: Statement;
        if (!typeOnly && next?.value === "@") {
            declaration = this.parseAnnotatedStatement();
        } else if (!typeOnly && next?.type === TokenType.IDENTIFIER && next.value === "declare") {
            declaration = this.parseStatementOrThrow();
            if (!("declared" in declaration) || declaration.declared !== true) {
                this.fail("Expected ambient declaration after 'export declare'", this.tokenAt(next));
            }
        } else if (typeOnly) {
            if (next?.type === TokenType.IDENTIFIER && next.value === "type") {
                declaration = this.parseTypeAliasStatement();
            } else if (next?.type === TokenType.IDENTIFIER && next.value === "interface") {
                declaration = this.parseInterfaceStatement();
            } else {
                this.fail("Expected type alias, interface, or named type export after 'export type'", this.tokenAt(next));
            }
        } else if (next?.type === TokenType.IDENTIFIER && (next.value === "enum" || this.isConstEnumStart())) {
            declaration = this.parseEnumStatement();
        } else if (next?.type === TokenType.IDENTIFIER && this.isVariableDeclarationKeyword(next.value)) {
            declaration = this.parseVarStatement();
        } else if (next?.type === TokenType.IDENTIFIER && (this.isFunctionDeclarationKeyword(next.value) || this.isAsyncFunctionDeclarationStart() || this.isSyncFunctionDeclarationStart())) {
            declaration = this.parseFunctionStatement();
        } else if (next?.type === TokenType.IDENTIFIER && next.value === "type") {
            declaration = this.parseTypeAliasStatement();
        } else if (next?.type === TokenType.IDENTIFIER && (next.value === "class" || this.isAbstractClassStart())) {
            declaration = this.parseClassStatement();
        } else if (next?.type === TokenType.IDENTIFIER && next.value === "interface") {
            declaration = this.parseInterfaceStatement();
        } else if (next?.type === TokenType.IDENTIFIER && (next.value === "namespace" || next.value === "module")) {
            declaration = this.parseNamespaceStatement(false);
        } else {
            this.fail("Expected declaration or export list after 'export'", this.tokenAt(next));
        }

        const statement: ExportStatement = new ExportStatement(declaration);
        if (typeOnly) {
            statement.typeOnly = true;
        }
        return this.attachNodeBounds(statement, exportKeyword, declaration.lastToken ?? this.getLastReadToken() ?? exportKeyword);
    }

    private parseExportSpecifierList(): ExportSpecifier[] {
        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' after 'export'", this.tokenAt(openBrace));
        }

        const specifiers: ExportSpecifier[] = [];
        while (this.tokens.hasMore) {
            const maybeCloseBrace = this.tokens.peek();
            if (maybeCloseBrace?.type === TokenType.SYMBOL && maybeCloseBrace.value === "}") {
                this.tokens.skip();
                break;
            }

            let typeOnly = false;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "type") {
                this.tokens.skip();
                typeOnly = true;
            }

            const localToken = this.tokens.read();
            if (localToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected exported symbol name", this.tokenAt(localToken));
            }
            const local = this.buildIdentifierFromToken(localToken);
            let exported = local;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "as") {
                this.tokens.skip();
                const exportedToken = this.tokens.read();
                if (exportedToken?.type !== TokenType.IDENTIFIER) {
                    this.fail("Expected exported name after 'as'", this.tokenAt(exportedToken));
                }
                exported = this.buildIdentifierFromToken(exportedToken);
            }
            const specifier: ExportSpecifier = new ExportSpecifier(exported);
            if (exported !== local) {
                specifier.local = local;
            }
            if (typeOnly) {
                specifier.typeOnly = true;
            }
            specifiers.push(this.attachNodeBounds(specifier, localToken, exported.lastToken ?? localToken));

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                continue;
            }
            this.fail("Expected ',' or '}' in export specifier list", this.tokenAt(separator));
        }
        return specifiers;
    }

    private parseImportStatement(): ImportStatement {
        const importKeyword = this.tokens.read();
        if (importKeyword?.type !== TokenType.IDENTIFIER || importKeyword.value !== "import") {
            this.fail("Expected 'import' statement", this.tokenAt(importKeyword));
        }

        let typeOnly = false;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "type") {
            this.tokens.skip();
            typeOnly = true;
        }

        const firstImportToken = this.tokens.peek();
        if (firstImportToken?.type === TokenType.STRING) {
            if (typeOnly) {
                this.fail("Expected imported bindings after 'import type'", this.tokenAt(firstImportToken));
            }
            const sourceToken = this.tokens.read()!;
            const statement: ImportStatement = new ImportStatement([], this.attachNodeBounds(
                    new StringLiteral(sourceToken.value),
                    sourceToken,
                    sourceToken
                ), undefined, undefined, undefined, true);
            return this.attachNodeBounds(statement, importKeyword, sourceToken);
        }

        let defaultImport: Identifier | undefined;
        let namespaceImport: Identifier | undefined;
        let specifiers: ImportSpecifier[] = [];

        let hasMoreBindingsAfterDefault = false;
        if (firstImportToken?.type === TokenType.IDENTIFIER) {
            const defaultToken = this.tokens.read()!;
            defaultImport = this.buildIdentifierFromToken(defaultToken);
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ",") {
                this.tokens.skip();
                hasMoreBindingsAfterDefault = true;
            }
        } else {
            hasMoreBindingsAfterDefault = true;
        }

        const nextToken = this.tokens.peek();
        if (hasMoreBindingsAfterDefault && nextToken?.type === TokenType.SYMBOL && nextToken.value === "{") {
            specifiers = this.parseImportSpecifierList();
        } else if (hasMoreBindingsAfterDefault && nextToken?.type === TokenType.SYMBOL && nextToken.value === "*") {
            this.tokens.skip();
            const asToken = this.tokens.read();
            if (asToken?.type !== TokenType.IDENTIFIER || asToken.value !== "as") {
                this.fail("Expected 'as' after '*' in namespace import", this.tokenAt(asToken));
            }
            const namespaceToken = this.tokens.read();
            if (namespaceToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected namespace import name", this.tokenAt(namespaceToken));
            }
            namespaceImport = this.buildIdentifierFromToken(namespaceToken);
        } else if (hasMoreBindingsAfterDefault) {
            this.fail("Expected import bindings or module string after 'import'", this.tokenAt(nextToken));
        }

        const fromKeyword = this.tokens.read();
        if (fromKeyword?.type !== TokenType.IDENTIFIER || fromKeyword.value !== "from") {
            this.fail("Expected 'from' after import bindings", this.tokenAt(fromKeyword));
        }

        const sourceToken = this.tokens.read();
        if (sourceToken?.type !== TokenType.STRING) {
            this.fail("Expected string literal module path in import statement", this.tokenAt(sourceToken));
        }

        const statement: ImportStatement = new ImportStatement(specifiers, this.attachNodeBounds(
                new StringLiteral(sourceToken.value),
                sourceToken,
                sourceToken
            ));
        if (defaultImport) {
            statement.defaultImport = defaultImport;
        }
        if (namespaceImport) {
            statement.namespaceImport = namespaceImport;
        }
        if (typeOnly) {
            statement.typeOnly = true;
        }
        return this.attachNodeBounds(statement, importKeyword, sourceToken);
    }

    private parseImportSpecifierList(): ImportSpecifier[] {
        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' after 'import'", this.tokenAt(openBrace));
        }

        const specifiers: ImportSpecifier[] = [];
        while (this.tokens.hasMore) {
            const maybeCloseBrace = this.tokens.peek();
            if (maybeCloseBrace?.type === TokenType.SYMBOL && maybeCloseBrace.value === "}") {
                this.tokens.skip();
                break;
            }

            let typeOnly = false;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "type") {
                this.tokens.skip();
                typeOnly = true;
            }

            let nameToken = this.tokens.read();
            if (nameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected imported symbol name", this.tokenAt(nameToken));
            }
            if (nameToken.value === "operator") {
                const parsedOperator = this.parseOperatorOverload();
                if (parsedOperator) {
                    nameToken = tokenWithValue(
                        nameToken,
                        `operator${parsedOperator.operator}`,
                        nameToken.range.start,
                        parsedOperator.endToken.range.end
                    );
                }
            }
            const imported = this.buildIdentifierFromToken(nameToken);
            let local: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "as") {
                this.tokens.skip();
                const localToken = this.tokens.read();
                if (localToken?.type !== TokenType.IDENTIFIER) {
                    this.fail("Expected local import name after 'as'", this.tokenAt(localToken));
                }
                local = this.buildIdentifierFromToken(localToken);
            }
            const specifier: ImportSpecifier = new ImportSpecifier(imported);
            if (local) {
                specifier.local = local;
            }
            if (typeOnly) {
                specifier.typeOnly = true;
            }
            specifiers.push(
                this.attachNodeBounds(
                    specifier,
                    nameToken,
                    local?.lastToken ?? nameToken
                )
            );

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                this.tokens.skip();
                break;
            }
            this.fail("Expected ',' or '}' in import specifier list", this.tokenAt(separator));
        }

        if (specifiers.length === 0) {
            this.fail("Expected at least one imported symbol", this.tokenAt());
        }

        return specifiers;
    }

    private parseEnumStatement(declared: boolean = false): EnumStatement {
        const startToken = this.tokens.peek();
        let isConstEnum = false;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "const") {
            isConstEnum = true;
            this.tokens.skip();
        }

        const enumKeyword = this.tokens.read();
        if (enumKeyword?.type !== TokenType.IDENTIFIER || enumKeyword.value !== "enum") {
            this.fail("Expected enum declaration statement", this.tokenAt(enumKeyword));
        }

        const enumNameToken = this.tokens.read();
        if (enumNameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected enum name after 'enum'", this.tokenAt(enumNameToken));
        }

        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start enum body", this.tokenAt(openBrace));
        }

        const members: EnumMember[] = [];
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close enum body", this.tokenAt(openBrace), "block");
            }
            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                const statement: EnumStatement = new EnumStatement(this.buildIdentifierFromToken(enumNameToken), members);
                if (declared) {
                    statement.declared = true;
                }
                if (isConstEnum) {
                    statement.isConst = true;
                }
                return this.attachNodeBounds(statement, startToken ?? enumKeyword, this.getLastReadToken() ?? enumNameToken);
            }

            if (token?.type === TokenType.SYMBOL && (token.value === "," || token.value === ";")) {
                this.tokens.skip();
                continue;
            }

            const nameToken = this.tokens.read();
            if (nameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected enum member name", this.tokenAt(nameToken));
            }
            let initializer: Expr | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                this.tokens.skip();
                initializer = this.parseAssignment();
            }
            const member: EnumMember = new EnumMember(this.buildIdentifierFromToken(nameToken));
            if (initializer) {
                member.initializer = initializer;
            }
            members.push(this.attachNodeBounds(member, nameToken, this.getLastReadToken() ?? nameToken));

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && (separator.value === "," || separator.value === ";")) {
                this.tokens.skip();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === "}") {
                continue;
            }
            this.fail("Expected ',' or '}' after enum member", this.tokenAt(separator));
        }

        this.fail("Expected '}' to close enum body", this.tokenAt(openBrace), "block");
    }

    private parseDeclareEnumStatement(): EnumStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before enum declaration", this.tokenAt(declareKeyword));
        }
        const statement = this.parseEnumStatement(true);
        statement.declared = true;
        return this.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? this.getLastReadToken() ?? declareKeyword);
    }

    private parseTypeAliasStatement(declared: boolean = false): TypeAliasStatement {
        const typeKeyword = this.tokens.read();
        if (typeKeyword?.type !== TokenType.IDENTIFIER || typeKeyword.value !== "type") {
            this.fail("Expected type alias declaration", this.tokenAt(typeKeyword));
        }

        const nameToken = this.tokens.read();
        if (nameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected type alias name after 'type'", this.tokenAt(nameToken));
        }

        const typeParameters = this.parseTypeParameterList();

        const equalsToken = this.tokens.read();
        if (equalsToken?.type !== TokenType.SYMBOL || equalsToken.value !== "=") {
            this.fail("Expected '=' in type alias declaration", this.tokenAt(equalsToken));
        }

        const targetType = this.parseTypeAnnotationNode();
        const statement: TypeAliasStatement = new TypeAliasStatement(this.buildIdentifierFromToken(nameToken), targetType);
        if (declared) {
            statement.declared = true;
        }
        if (typeParameters.length > 0) {
            statement.typeParameters = typeParameters;
        }
        return this.attachNodeBounds(statement, typeKeyword, targetType.lastToken ?? this.getLastReadToken() ?? typeKeyword);
    }

    private parseFunctionStatement(): FunctionStatement {
        const firstKeyword = this.tokens.read();
        let declarationKeyword = firstKeyword;
        let isAsyncFunction = false;
        let isSyncFunction = false;
        if (firstKeyword?.type === TokenType.IDENTIFIER && firstKeyword.value === "async") {
            isAsyncFunction = true;
            declarationKeyword = this.tokens.read();
        } else if (firstKeyword?.type === TokenType.IDENTIFIER && firstKeyword.value === "sync") {
            isSyncFunction = true;
            declarationKeyword = this.tokens.read();
        }
        if (
            declarationKeyword?.type !== TokenType.IDENTIFIER ||
            !FUNCTION_DECLARATION_KEYWORDS.includes(declarationKeyword.value as FunctionDeclarationKind)
        ) {
            this.fail("Expected function declaration statement", this.tokenAt(declarationKeyword));
        }

        let isGeneratorFunction = false;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "*") {
            this.tokens.skip();
            isGeneratorFunction = true;
        }

        // Leading type parameters introduce a generic extension declaration, e.g.
        // `fun <T> Array<T>.demo()`. They are merged with any type parameters that
        // appear after the method name.
        const leadingTypeParameters = this.parseTypeParameterList();

        const firstNameToken = this.tokens.read();
        if (firstNameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected function name after declaration keyword", this.tokenAt(firstNameToken));
        }

        let receiverType: Identifier | undefined;
        let receiverTypeArguments: Identifier[] | undefined;
        let overloadedOperator: OverloadableOperator | undefined;
        let nameToken = firstNameToken;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "<") {
            const parsedReceiverTypeArguments = this.tryParseReceiverTypeArguments();
            if (parsedReceiverTypeArguments) {
                receiverTypeArguments = parsedReceiverTypeArguments;
            }
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "[") {
            const parsedReceiverType = this.parseReceiverTypeSuffix(firstNameToken);
            if (parsedReceiverType) {
                receiverType = parsedReceiverType.receiverType;
                receiverTypeArguments = parsedReceiverType.receiverTypeArguments;
            }
        }
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ".") {
            this.tokens.skip();
            receiverType ??= this.buildIdentifierFromToken(firstNameToken);
            nameToken = this.tokens.read()!;
            if (nameToken.type !== TokenType.IDENTIFIER) {
                this.fail("Expected extension method name after receiver type", this.tokenAt(nameToken));
            }
            if (nameToken.value === "operator") {
                const parsedOperator = this.parseOperatorOverload();
                if (!parsedOperator) {
                    this.fail("Expected overloadable operator after 'operator'", this.tokenAt(this.tokens.peek()));
                }
                overloadedOperator = parsedOperator.operator;
                nameToken = tokenWithValue(
                    nameToken,
                    `operator${overloadedOperator}`,
                    nameToken.range.start,
                    parsedOperator.endToken.range.end
                );
            }
        }

        const typeParameters = [...leadingTypeParameters, ...this.parseTypeParameterList()];

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after function name", this.tokenAt(openParen));
        }

        const parameters: FunctionParameter[] = [];
        parameters.push(...this.parseFunctionParameters());

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after function parameters", this.tokenAt(closeParen));
        }

        let returnType: Identifier | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
            this.tokens.skip();
            returnType = this.parseReturnTypeAnnotationNode();
        }

        let missingBody = false;
        let body: BlockStatement;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "{") {
            body = this.parseBlockStatement();
        } else if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=>") {
            body = this.parseExpressionBodyAsBlock();
        } else {
            missingBody = true;
            body = this.attachNodeBounds(
                new BlockStatement([]),
                nameToken,
                this.getLastReadToken() ?? nameToken
            );
            const maybeSemicolon = this.tokens.peek();
            if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
                this.tokens.skip();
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
        if (typeParameters.length > 0) {
            statement.typeParameters = typeParameters;
        }
        this.attachNonEnumerableToken(statement, "parametersCloseParen", closeParen);
        if (returnType) {
            statement.returnType = returnType;
        }

        return this.attachNodeBounds(statement, declarationKeyword, this.getLastReadToken() ?? declarationKeyword);
    }

    private parseExpressionBodyAsBlock(): BlockStatement {
        const arrowToken = this.tokens.read();
        if (arrowToken?.type !== TokenType.SYMBOL || arrowToken.value !== "=>") {
            this.fail("Expected '=>' before shorthand function body", this.tokenAt(arrowToken));
        }

        const expression = this.parseAssignment();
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

        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ";") {
            this.tokens.skip();
        }

        return block;
    }

    private parseDeclareFunctionStatement(): FunctionStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before function declaration", this.tokenAt(declareKeyword));
        }

        const statement = this.parseFunctionStatement();
        statement.declared = true;
        return this.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? this.getLastReadToken() ?? declareKeyword);
    }

    private parseDeclareTypeAliasStatement(): TypeAliasStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before type alias declaration", this.tokenAt(declareKeyword));
        }

        const statement = this.parseTypeAliasStatement(true);
        statement.declared = true;
        return this.attachNodeBounds(statement, declareKeyword, statement.lastToken ?? this.getLastReadToken() ?? declareKeyword);
    }

    private parseDeclareVariableStatement(): VarStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before variable declaration", this.tokenAt(declareKeyword));
        }

        const variableKeyword = this.tokens.peek();
        if (variableKeyword?.type !== TokenType.IDENTIFIER || !this.isVariableDeclarationKeyword(variableKeyword.value)) {
            this.fail("Expected variable declaration keyword after 'declare'", this.tokenAt(variableKeyword));
        }

        const statement = this.parseVarStatement();
        statement.declared = true;

        const maybeSemicolon = this.tokens.peek();
        if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
            this.tokens.skip();
        }

        return this.attachNodeBounds(statement, declareKeyword, this.getLastReadToken() ?? declareKeyword);
    }

    private parseDeclareClassStatement(): ClassStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before class declaration", this.tokenAt(declareKeyword));
        }

        const classKeyword = this.tokens.peek();
        if (classKeyword?.type !== TokenType.IDENTIFIER || (classKeyword.value !== "class" && !this.isAbstractClassStart())) {
            this.fail("Expected 'class' or 'abstract class' after 'declare'", this.tokenAt(classKeyword));
        }

        const statement = this.parseClassStatement(true);
        statement.declared = true;

        const maybeSemicolon = this.tokens.peek();
        if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
            this.tokens.skip();
        }

        return this.attachNodeBounds(statement, declareKeyword, this.getLastReadToken() ?? declareKeyword);
    }

    private parseDeclareInterfaceStatement(): InterfaceStatement {
        const declareKeyword = this.tokens.read();
        if (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare") {
            this.fail("Expected 'declare' before interface declaration", this.tokenAt(declareKeyword));
        }

        const interfaceKeyword = this.tokens.peek();
        if (interfaceKeyword?.type !== TokenType.IDENTIFIER || interfaceKeyword.value !== "interface") {
            this.fail("Expected 'interface' after 'declare'", this.tokenAt(interfaceKeyword));
        }

        const statement = this.parseInterfaceStatement(true);
        statement.declared = true;

        const maybeSemicolon = this.tokens.peek();
        if (maybeSemicolon?.type === TokenType.SYMBOL && maybeSemicolon.value === ";") {
            this.tokens.skip();
        }

        return this.attachNodeBounds(statement, declareKeyword, this.getLastReadToken() ?? declareKeyword);
    }

    private parseNamespaceStatement(declared: boolean): NamespaceStatement {
        const declareKeyword = declared ? this.tokens.read() : undefined;
        if (declared && (declareKeyword?.type !== TokenType.IDENTIFIER || declareKeyword.value !== "declare")) {
            this.fail("Expected 'declare' before namespace declaration", this.tokenAt(declareKeyword));
        }

        if (declared && this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "global") {
            return this.parseDeclareGlobalStatement(declareKeyword);
        }

        const namespaceKeyword = this.tokens.read();
        if (
            namespaceKeyword?.type !== TokenType.IDENTIFIER ||
            (namespaceKeyword.value !== "namespace" && namespaceKeyword.value !== "module")
        ) {
            this.fail("Expected 'namespace' or 'module' after 'declare'", this.tokenAt(namespaceKeyword));
        }

        const namespaceNameToken = this.tokens.read();
        const isExternalModuleName = declared && namespaceKeyword.value === "module" && namespaceNameToken?.type === TokenType.STRING;
        if (namespaceNameToken?.type !== TokenType.IDENTIFIER && !isExternalModuleName) {
            this.fail("Expected namespace or module name after declaration keyword", this.tokenAt(namespaceNameToken));
        }

        const names: Identifier[] = [];
        let externalModuleName: StringLiteral | undefined;
        if (namespaceNameToken?.type === TokenType.IDENTIFIER) {
            names.push(this.buildIdentifierFromToken(namespaceNameToken));
            while (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ".") {
                this.tokens.skip();
                const segmentToken = this.tokens.read();
                if (segmentToken?.type !== TokenType.IDENTIFIER) {
                    this.fail("Expected identifier after '.' in namespace name", this.tokenAt(segmentToken));
                }
                names.push(this.buildIdentifierFromToken(segmentToken));
            }
        } else if (namespaceNameToken?.type === TokenType.STRING) {
            externalModuleName = this.attachNodeBounds(
                new StringLiteral(namespaceNameToken.value),
                namespaceNameToken,
                namespaceNameToken
            );
        }

        const body = declared ? this.parseAmbientNamespaceBody() : this.parseBlockStatement();
        if (declared) {
            this.markAmbientDeclarations(body.body);
        }

        const statement: NamespaceStatement = new NamespaceStatement(
            namespaceKeyword.value,
            body,
            declared || undefined,
            undefined,
            names.length > 0 ? names : undefined,
            externalModuleName
        );
        const firstToken = declareKeyword ?? namespaceKeyword;
        return this.attachNodeBounds(statement, firstToken, this.getLastReadToken() ?? firstToken);
    }

    private parseDeclareGlobalStatement(declareKeyword: Token | undefined): NamespaceStatement {
        const globalKeyword = this.tokens.read();
        if (globalKeyword?.type !== TokenType.IDENTIFIER || globalKeyword.value !== "global") {
            this.fail("Expected 'global' after 'declare'", this.tokenAt(globalKeyword));
        }

        const body = this.parseAmbientNamespaceBody();
        this.markAmbientDeclarations(body.body);

        const statement: NamespaceStatement = new NamespaceStatement("namespace", body, true, true);
        return this.attachNodeBounds(statement, declareKeyword ?? globalKeyword, this.getLastReadToken() ?? globalKeyword);
    }

    private parseAmbientNamespaceBody(): BlockStatement {
        const bodyStartOffset = this.tokens.offset;
        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start namespace body", this.tokenAt(openBrace));
        }

        let depth = 1;
        let closeBrace: Token | undefined;
        while (this.tokens.hasMore) {
            const token = this.tokens.read();
            if (token?.type !== TokenType.SYMBOL) continue;
            if (token.value === "{") depth += 1;
            if (token.value === "}") {
                depth -= 1;
                if (depth === 0) {
                    closeBrace = token;
                    break;
                }
            }
        }
        if (!closeBrace) {
            this.fail("Expected '}' to close namespace body", this.tokenAt(openBrace), "block");
        }

        // Parse a detached token slice so unsupported declaration-file members can be
        // recovered without moving the surrounding file parser out of the namespace.
        const bodyTokens: Token[] = this.tokens.items.slice(bodyStartOffset, this.tokens.offset);
        const nestedParser = new Parser(new ListReader(bodyTokens), { language: this.language });
        const parsed = nestedParser.parseStatement();
        if (parsed instanceof BlockStatement) {
            return parsed;
        }
        return this.attachNodeBounds(new BlockStatement([]), openBrace, closeBrace);
    }

    private markAmbientDeclarations(statements: Statement[]): void {
        for (const statement of statements) {
            const declaration = statement instanceof ExportStatement
                ? (statement as ExportStatement).declaration
                : statement;
            if (!declaration) continue;
            if (declaration instanceof VarStatement || declaration instanceof FunctionStatement ||
                declaration instanceof ClassStatement || declaration instanceof InterfaceStatement ||
                declaration instanceof TypeAliasStatement || declaration instanceof EnumStatement ||
                declaration instanceof AnnotationStatement ||
                declaration instanceof NamespaceStatement) {
                (declaration as { declared?: boolean }).declared = true;
            }
        }
    }

    private parseAnnotationParameters(): FunctionParameter[] {
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "...") {
            return this.parseFunctionParameters();
        }
        const parameters = this.parseClassPrimaryConstructorParameters();
        return parameters.map<FunctionParameter>((parameter): FunctionParameter => {
            const functionParameter: FunctionParameter = new FunctionParameter(parameter.name);
            if (parameter.declarationKind === "val" || parameter.declarationKind === "const") {
                functionParameter.accessModifier = "public";
                functionParameter.isReadonly = true;
            } else if (parameter.declarationKind === "var" || parameter.declarationKind === "let") {
                functionParameter.accessModifier = "public";
            }
            if (parameter.accessModifier) {
                functionParameter.accessModifier = parameter.accessModifier;
            }
            if (parameter.isReadonly) {
                functionParameter.isReadonly = true;
            }
            if (parameter.typeAnnotation) {
                functionParameter.typeAnnotation = parameter.typeAnnotation;
            }
            if (parameter.defaultValue) {
                functionParameter.defaultValue = parameter.defaultValue;
            }
            return this.attachNodeBounds(functionParameter, parameter.firstToken, parameter.lastToken);
        });
    }

    private parseTypeScriptExportAssignmentStatement(): ExprStatement {
        const exportKeyword = this.tokens.read();
        if (exportKeyword?.type !== TokenType.IDENTIFIER || exportKeyword.value !== "export") {
            this.fail("Expected 'export' in export assignment", this.tokenAt(exportKeyword));
        }

        const equalsToken = this.tokens.read();
        if (equalsToken?.type !== TokenType.SYMBOL || equalsToken.value !== "=") {
            this.fail("Expected '=' after 'export'", this.tokenAt(equalsToken));
        }

        const expression = this.parseExpressionOrThrow();
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ";") {
            this.tokens.skip();
        }

        return this.attachNodeBounds(
            new ExprStatement(expression),
            exportKeyword,
            this.getLastReadToken() ?? exportKeyword
        );
    }

    private parseFunctionParameters(allowParameterProperties: boolean = false): FunctionParameter[] {
        const parameters: FunctionParameter[] = [];
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
            return parameters;
        }

        while (this.tokens.hasMore) {
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
                break;
            }
            const annotations = this.parseAnnotations();
            let parameterAccessModifier: FunctionParameter["accessModifier"] | undefined;
            let parameterReadonly = false;
            let propertyModifierToken: Token | undefined;
            while (this.tokens.peek()?.type === TokenType.IDENTIFIER) {
                const modifier = this.tokens.peek()!.value;
                if (modifier === "public" || modifier === "private" || modifier === "protected") {
                    propertyModifierToken ??= this.tokens.peek();
                    this.tokens.skip();
                    parameterAccessModifier = modifier;
                    continue;
                }
                if (modifier === "readonly") {
                    propertyModifierToken ??= this.tokens.peek();
                    parameterReadonly = true;
                    this.tokens.skip();
                    continue;
                }
                break;
            }
            if (propertyModifierToken && !allowParameterProperties) {
                this.fail("Parameter properties are only allowed in constructors", this.tokenAt(propertyModifierToken));
            }

            let parameterRest = false;
            const maybeRestToken = this.tokens.peek();
            if (maybeRestToken?.type === TokenType.SYMBOL && maybeRestToken.value === "...") {
                this.tokens.skip();
                parameterRest = true;
            }

            const parameterNameToken = this.tokens.peek();
            const parameterName = this.parseBindingName();
            if (propertyModifierToken && !(parameterName instanceof Identifier)) {
                this.fail("A parameter property must use an identifier name", this.tokenAt(parameterNameToken));
            }

            let parameterOptional = false;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
                if (parameterRest) {
                    this.fail("Rest parameter cannot be optional", this.tokenAt(this.tokens.peek()));
                }
                this.tokens.skip();
                parameterOptional = true;
            }

            let parameterTypeAnnotation: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                this.tokens.skip();
                parameterTypeAnnotation = this.parseTypeAnnotationNode();
            }

            let parameterDefaultValue: Expr | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                this.tokens.skip();
                parameterDefaultValue = this.parseAssignment();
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

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                if (parameterRest) {
                    this.fail("Rest parameter must be last", this.tokenAt(separator));
                }
                this.tokens.skip();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === ")") {
                break;
            }
            this.fail("Expected ',' or ')' in function parameter list", this.tokenAt(separator));
        }

        return parameters;
    }

    private operatorOverloadFromToken(token: Token | undefined): BinaryExpression["operator"] | undefined {
        if (token?.type !== TokenType.SYMBOL) {
            return undefined;
        }
        const candidate = token.value as BinaryExpression["operator"];
        return candidate in BINARY_OPERATOR_INFO && candidate !== "in" && candidate !== "instanceof" && candidate !== "|>" ? candidate : undefined;
    }

    private parseOperatorOverload(): ParsedOperatorOverload | undefined {
        const token = this.tokens.peek();
        if (token?.type !== TokenType.SYMBOL) {
            return undefined;
        }
        if (token.value === "[") {
            this.tokens.skip();
            const closeBracket = this.tokens.read();
            if (closeBracket?.type !== TokenType.SYMBOL || closeBracket.value !== "]") {
                this.fail("Expected ']' after 'operator['", this.tokenAt(closeBracket));
            }
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                const equalsToken = this.tokens.read()!;
                return { operator: "[]=", endToken: equalsToken };
            }
            return { operator: "[]", endToken: closeBracket };
        }
        const operator = this.operatorOverloadFromToken(token);
        if (!operator) {
            return undefined;
        }
        this.tokens.skip();
        return { operator, endToken: token };
    }

    private parseClassMember(allowSignatureOnly: boolean = false): ClassMember[] {
        const annotations = this.parseAnnotations();
        const members = this.parseClassMemberDeclaration(allowSignatureOnly);
        if (annotations.length > 0) {
            for (const annotation of annotations) {
                if (annotation.name.name !== "FFIName") continue;
                if (members.some((member) => !(member instanceof ClassMethodMember))) {
                    this.fail("'@FFIName' can only be applied to a class method", this.tokenAt(annotation.name.firstToken));
                }
                if (annotation.args.length !== 1 || !(annotation.args[0] instanceof StringLiteral)) {
                    this.fail("Expected a single string argument in '@FFIName'", this.tokenAt(annotation.args[0]?.firstToken));
                }
            }
            for (const member of members) {
                const existingAnnotations: AnnotationApplication[] = member.annotations ?? [];
                member.annotations = [...existingAnnotations, ...annotations];
            }
            const firstMember = members[0];
            if (firstMember) {
                this.attachNodeBounds(firstMember, annotations[0]?.firstToken, firstMember.lastToken);
            }
        }
        return members;
    }

    private parseClassMemberDeclaration(allowSignatureOnly: boolean = false): ClassMember[] {
        const firstToken = this.tokens.peek();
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

        while (this.tokens.peek()?.type === TokenType.IDENTIFIER && isClassMemberModifier(this.tokens.peek()!.value)) {
            if (this.classMemberModifierLooksLikeName()) {
                break;
            }
            const modifierToken = this.tokens.read()!;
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
        if (this.language === "vexa" && this.tokens.peek()?.type === TokenType.IDENTIFIER) {
            const keywordValue = this.tokens.peek()!.value;
            if (this.isVariableDeclarationKeyword(keywordValue) &&
                (!this.classMemberModifierLooksLikeName() || (keywordValue === "var" &&
                    this.peekToken(1)?.value === "!" && this.peekToken(2)?.type === TokenType.IDENTIFIER))) {
                const declarationKeyword = this.tokens.read()!;
                memberStartToken ??= declarationKeyword;
                fieldDeclarationKind = declarationKeyword.value as VariableDeclarationKind;
                if (
                    fieldDeclarationKind === "var" &&
                    this.tokens.peek()?.type === TokenType.SYMBOL &&
                    this.tokens.peek()?.value === "!"
                ) {
                    this.tokens.skip();
                    uncheckedInitialization = true;
                }
                if (fieldDeclarationKind === "val" || fieldDeclarationKind === "const") {
                    isReadonlyMember = true;
                    readonlyToken = declarationKeyword;
                }
            } else if (this.isFunctionDeclarationKeyword(keywordValue) && !this.classMemberModifierLooksLikeName()) {
                functionDeclarationKeyword = this.tokens.read()!;
                memberStartToken ??= functionDeclarationKeyword;
            }
        }

        let accessorKind: ClassMethodMember["accessorKind"] | undefined;
        let accessorKeywordToken: Token | undefined;
        let autoAccessor = false;
        const possibleAccessor = this.tokens.peek();
        if (
            possibleAccessor?.type === TokenType.IDENTIFIER &&
            (possibleAccessor.value === "get" || possibleAccessor.value === "set" || possibleAccessor.value === "accessor") &&
            (
                this.tokens.items[this.tokens.offset + 1]?.type === TokenType.IDENTIFIER ||
                (
                    this.tokens.items[this.tokens.offset + 1]?.type === TokenType.SYMBOL &&
                    ["[", "#"].includes(this.tokens.items[this.tokens.offset + 1]!.value)
                )
            )
        ) {
            accessorKeywordToken = this.tokens.read()!;
            if (possibleAccessor.value === "accessor") autoAccessor = true;
            else accessorKind = possibleAccessor.value;
        }

        let isGeneratorMember = false;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "*") {
            this.tokens.skip();
            isGeneratorMember = true;
        }

        let computedMemberKey: Expr | undefined;
        let computedMemberCloseBracket: Token | undefined;
        let memberNameToken = this.tokens.read();
        if (memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "[") {
            computedMemberKey = this.parseExpressionOrThrow();
            computedMemberCloseBracket = this.tokens.read();
            if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
                this.fail("Expected ']' after computed class member name", this.tokenAt(computedMemberCloseBracket));
            }
            memberNameToken = undefined;
        }
        const privateMemberNameToken = memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "#"
            ? this.tokens.read()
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
            this.fail("Expected class member name", this.tokenAt(memberNameToken));
        }

        let overloadedOperator: OverloadableOperator | undefined;
        let resolvedMemberNameToken = effectiveMemberNameToken;
        if (
            !computedMemberKey &&
            effectiveMemberNameToken?.value === "operator" &&
            this.tokens.peek()?.value !== ":" &&
            this.tokens.peek()?.value !== "?" &&
            this.tokens.peek()?.value !== "!" &&
            this.tokens.peek()?.value !== "=" &&
            this.tokens.peek()?.value !== ";"
        ) {
            const parsedOperator = this.parseOperatorOverload();
            if (!parsedOperator) {
                this.fail("Expected overloadable operator after 'operator'", this.tokenAt(this.tokens.peek()));
            }
            overloadedOperator = parsedOperator.operator;
            resolvedMemberNameToken = tokenWithValue(
                effectiveMemberNameToken,
                `operator${overloadedOperator}`,
                effectiveMemberNameToken.range.start,
                parsedOperator.endToken.range.end
            );
        }

        const resolvedMemberName = computedMemberKey
            ? this.buildComputedMemberIdentifier(computedMemberKey, memberStartToken ?? firstToken, computedMemberCloseBracket!)
            : this.buildIdentifierFromToken(resolvedMemberNameToken!);

        let optional = false;
        let definiteAssignment = false;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
            this.tokens.skip();
            optional = true;
        } else if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "!") {
            this.tokens.skip();
            definiteAssignment = true;
        }

        const methodTypeParameters = this.parseTypeParameterList();
        if ((methodTypeParameters.length > 0) || (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(")) {
            if (definiteAssignment) {
                this.fail("Definite assignment assertions are only allowed on class fields", this.tokenAt(this.getLastReadToken()));
            }
            if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(")) {
                this.fail("Expected '(' after method type parameters", this.tokenAt(this.tokens.peek()));
            }
            this.tokens.skip();
            const parameters = this.parseFunctionParameters(resolvedMemberName.name === "constructor");

            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after method parameters", this.tokenAt(closeParen));
            }

            let returnType: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                this.tokens.skip();
                returnType = this.parseReturnTypeAnnotationNode();
            }

            if (
                this.tokens.peek()?.type !== TokenType.SYMBOL ||
                (this.tokens.peek()?.value !== "{" && this.tokens.peek()?.value !== "=>")
            ) {
                const signatureOnlyBody = this.attachNodeBounds(
                    new BlockStatement([]),
                    memberNameToken,
                    this.getLastReadToken() ?? memberNameToken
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
                    this.attachNonEnumerableToken(signatureOnlyMethod, "declarationKeywordToken", functionDeclarationKeyword);
                }
                if (accessorKind) {
                    this.attachNonEnumerableToken(signatureOnlyMethod, "accessorToken", accessorKeywordToken!);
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
                this.applyClassMemberModifiers(signatureOnlyMethod, {
                    override: isOverrideMember,
                    accessModifier,
                    readonly: isReadonlyMember,
                    static: isStaticMember,
                    abstract: isAbstractMember
                });
                if (readonlyToken) {
                    this.attachNonEnumerableToken(signatureOnlyMethod, "readonlyToken", readonlyToken);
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
                this.attachNonEnumerableToken(signatureOnlyMethod, "parametersCloseParen", closeParen);
                if (returnType) {
                    signatureOnlyMethod.returnType = returnType;
                }

                return [this.attachNodeBounds(signatureOnlyMethod, memberStartToken, this.getLastReadToken() ?? memberNameToken)];
            }

            const methodMember: ClassMethodMember = new ClassMethodMember(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=>"
                    ? this.parseExpressionBodyAsBlock()
                    : this.parseBlockStatement(), resolvedMemberName, parameters);
            if (computedMemberKey) {
                methodMember.computed = true;
                methodMember.computedKey = computedMemberKey;
            }
            if (overloadedOperator) {
                methodMember.operator = overloadedOperator;
            }
            if (functionDeclarationKeyword) {
                methodMember.declarationKind = functionDeclarationKeyword.value as FunctionDeclarationKind;
                this.attachNonEnumerableToken(methodMember, "declarationKeywordToken", functionDeclarationKeyword);
            }
            if (accessorKind) {
                this.attachNonEnumerableToken(methodMember, "accessorToken", accessorKeywordToken!);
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
            this.applyClassMemberModifiers(methodMember, {
                override: isOverrideMember,
                accessModifier,
                readonly: isReadonlyMember,
                static: isStaticMember,
                abstract: isAbstractMember
            });
            if (readonlyToken) {
                this.attachNonEnumerableToken(methodMember, "readonlyToken", readonlyToken);
            }
            if (optional) {
                methodMember.optional = true;
            }
            if (methodTypeParameters.length > 0) {
                methodMember.typeParameters = methodTypeParameters;
            }
            this.attachNonEnumerableToken(methodMember, "parametersCloseParen", closeParen);
            if (returnType) {
                methodMember.returnType = returnType;
            }

            return [this.attachNodeBounds(methodMember, memberStartToken, this.getLastReadToken() ?? memberNameToken)];
        }

        if (accessorKind) {
            this.fail("Expected '(' after accessor name", this.tokenAt(this.tokens.peek()));
        }

        let typeAnnotation: Identifier | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
            this.tokens.skip();
            typeAnnotation = this.parseTypeAnnotationNode();
        }

        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=>") {
            const getterMember: ClassMethodMember = new ClassMethodMember(this.parseExpressionBodyAsBlock(), resolvedMemberName, [], undefined, "get");
            this.applyClassMemberModifiers(getterMember, {
                override: isOverrideMember,
                accessModifier,
                readonly: isReadonlyMember,
                static: isStaticMember,
                abstract: isAbstractMember
            });
            if (typeAnnotation) {
                getterMember.returnType = typeAnnotation;
            }
            Object.defineProperty(getterMember, "getterShorthand", {
                value: true,
                enumerable: false,
                configurable: true,
                writable: true
            });

            return [this.attachNodeBounds(getterMember, memberStartToken, this.getLastReadToken() ?? memberNameToken)];
        }

        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "{") {
            this.tokens.skip(); // consume `{`
            const compoundGetters: ClassMethodMember[] = [];
            const compoundSetters: ClassMethodMember[] = [];

            while (this.tokens.hasMore) {
                const peekToken = this.tokens.peek();
                if (peekToken?.type === TokenType.SYMBOL && peekToken.value === "}") break;
                if (peekToken?.type === TokenType.SYMBOL && peekToken.value === ";") {
                    this.tokens.skip();
                    continue;
                }

                const subKeyword = this.tokens.read();
                if (subKeyword?.type !== TokenType.IDENTIFIER || (subKeyword.value !== "get" && subKeyword.value !== "set")) {
                    this.fail("Expected 'get' or 'set' inside accessor block", this.tokenAt(subKeyword));
                }

                if (subKeyword.value === "get") {
                    const getterBody = this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=>"
                        ? this.parseExpressionBodyAsBlock()
                        : this.parseBlockStatement();
                    const getterMember: ClassMethodMember = new ClassMethodMember(getterBody, resolvedMemberName, [], undefined, "get");
                    if (typeAnnotation) {
                        getterMember.returnType = typeAnnotation;
                    }
                    this.applyClassMemberModifiers(getterMember, {
                        override: isOverrideMember, accessModifier,
                        readonly: isReadonlyMember, static: isStaticMember, abstract: isAbstractMember
                    });
                    this.attachNonEnumerableToken(getterMember, "accessorToken", subKeyword);
                    compoundGetters.push(this.attachNodeBounds(getterMember, subKeyword, this.getLastReadToken() ?? subKeyword));
                } else {
                    let setterParam: FunctionParameter;
                    if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                        this.tokens.skip();
                        const paramNameToken = this.tokens.read();
                        if (paramNameToken?.type !== TokenType.IDENTIFIER) {
                            this.fail("Expected setter parameter name", this.tokenAt(paramNameToken));
                        }
                        let paramType: Identifier | undefined = typeAnnotation;
                        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                            this.tokens.skip();
                            paramType = this.parseTypeAnnotationNode();
                        }
                        const closeParen = this.tokens.read();
                        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                            this.fail("Expected ')' after setter parameter", this.tokenAt(closeParen));
                        }
                        const paramName = this.buildIdentifierFromToken(paramNameToken);
                        setterParam = this.attachNodeBounds(
                            new FunctionParameter(paramName),
                            paramNameToken, this.getLastReadToken() ?? paramNameToken
                        );
                        if (paramType) {
                            setterParam.typeAnnotation = paramType;
                        }
                    } else {
                        const newValueIdent = this.attachNodeBounds(
                            new Identifier("newValue"),
                            subKeyword, subKeyword
                        );
                        setterParam = this.attachNodeBounds(
                            new FunctionParameter(newValueIdent),
                            subKeyword, subKeyword
                        );
                        if (typeAnnotation) {
                            setterParam.typeAnnotation = typeAnnotation;
                        }
                    }
                    const setterBody = this.parseBlockStatement();
                    const setterMember: ClassMethodMember = new ClassMethodMember(setterBody, resolvedMemberName, [setterParam], undefined, "set");
                    this.applyClassMemberModifiers(setterMember, {
                        override: isOverrideMember, accessModifier,
                        readonly: isReadonlyMember, static: isStaticMember, abstract: isAbstractMember
                    });
                    this.attachNonEnumerableToken(setterMember, "accessorToken", subKeyword);
                    compoundSetters.push(this.attachNodeBounds(setterMember, subKeyword, this.getLastReadToken() ?? subKeyword));
                }

                this.consumeStatementSeparator("block", this.getLastReadToken());
            }

            const closeBrace = this.tokens.read();
            if (closeBrace?.type !== TokenType.SYMBOL || closeBrace.value !== "}") {
                this.fail("Expected '}' to close accessor block", this.tokenAt(this.tokens.peek()));
            }
            const compoundMembers = [...compoundGetters, ...compoundSetters];
            if (compoundMembers.length === 0) {
                this.fail("Accessor block must contain at least one 'get' or 'set'", this.tokenAt(closeBrace));
            }

            return compoundMembers;
        }

        let initializer: Expr | undefined;
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
            this.tokens.skip();
            initializer = this.parseAssignment();
        }

        const fieldMember: ClassFieldMember = new ClassFieldMember(resolvedMemberName);
        if (autoAccessor) fieldMember.autoAccessor = true;
        this.applyClassMemberModifiers(fieldMember, {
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
            this.attachNonEnumerableToken(fieldMember, "readonlyToken", readonlyToken);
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
        if (typeAnnotation) {
            fieldMember.typeAnnotation = typeAnnotation;
        }
        if (initializer) {
            fieldMember.initializer = initializer;
        }
        return [this.attachNodeBounds(fieldMember, memberStartToken, this.getLastReadToken() ?? memberNameToken)];
    }

    private classMemberModifierLooksLikeName(): boolean {
        const nextValue = this.peekToken(1)?.value;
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

    private applyClassMemberModifiers(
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

    private parseClassPrimaryConstructorParameters(): ClassPrimaryConstructorParameter[] {
        const parameters: ClassPrimaryConstructorParameter[] = [];
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
            return parameters;
        }

        while (this.tokens.hasMore) {
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")") {
                break;
            }

            const annotations = this.parseAnnotations();
            for (const annotation of annotations) {
                if (annotation.name.name !== "FFISize" && annotation.name.name !== "FFIOffset" && annotation.name.name !== "FFIAlign") {
                    continue;
                }
                if (annotation.args.length !== 1 || !(annotation.args[0] instanceof IntLiteral)) {
                    this.fail(`Expected a single integer argument in '@${annotation.name.name}'`, this.tokenAt(annotation.args[0]?.firstToken));
                }
            }

            const firstToken = this.tokens.peek();
            let parameterAccessModifier: ClassPrimaryConstructorParameter["accessModifier"] | undefined;
            let parameterReadonly = false;
            while (this.tokens.peek()?.type === TokenType.IDENTIFIER) {
                const modifier = this.tokens.peek()!.value;
                if (modifier === "public" || modifier === "private" || modifier === "protected") {
                    this.tokens.skip();
                    parameterAccessModifier = modifier;
                    continue;
                }
                if (modifier === "readonly") {
                    parameterReadonly = true;
                    this.tokens.skip();
                    continue;
                }
                break;
            }

            const declarationOrNameToken = this.tokens.read();
            if (declarationOrNameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected parameter name in class primary constructor", this.tokenAt(declarationOrNameToken));
            }

            let declarationKind: VariableDeclarationKind = "const";
            let parameterNameToken: Token | undefined;
            if (VARIABLE_DECLARATION_KEYWORDS.includes(declarationOrNameToken.value as VariableDeclarationKind)) {
                declarationKind = declarationOrNameToken.value as VariableDeclarationKind;
                parameterNameToken = this.tokens.read();
            } else {
                parameterNameToken = declarationOrNameToken;
            }

            if (parameterNameToken?.type !== TokenType.IDENTIFIER) {
                this.fail("Expected parameter name in class primary constructor", this.tokenAt(parameterNameToken));
            }

            let parameterTypeAnnotation: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                this.tokens.skip();
                parameterTypeAnnotation = this.parseTypeAnnotationNode();
            }

            let parameterDefaultValue: Expr | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "=") {
                this.tokens.skip();
                parameterDefaultValue = this.parseAssignment();
            }

            const parameter: ClassPrimaryConstructorParameter = new ClassPrimaryConstructorParameter(
                declarationKind,
                this.buildIdentifierFromToken(parameterNameToken),
                undefined,
                undefined,
                annotations.length > 0 ? annotations : undefined,
                parameterAccessModifier,
                parameterReadonly || undefined
            );
            if (parameterTypeAnnotation) {
                parameter.typeAnnotation = parameterTypeAnnotation;
            }
            if (parameterDefaultValue) {
                parameter.defaultValue = parameterDefaultValue;
            }
            parameters.push(this.attachNodeBounds(parameter, annotations[0]?.firstToken ?? firstToken, this.getLastReadToken() ?? firstToken));

            const separator = this.tokens.peek();
            if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                this.tokens.skip();
                continue;
            }
            if (separator?.type === TokenType.SYMBOL && separator.value === ")") {
                break;
            }
            this.fail("Expected ',' or ')' in class primary constructor parameter list", this.tokenAt(separator));
        }

        return parameters;
    }

    private parseClassDelegateExpression(): Expr {
        if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "{") {
            this.tokens.skip();
            return this.parseObjectLiteral();
        }
        return this.parseAssignment();
    }

    private parseClassStatement(declared: boolean = false): ClassStatement {
        return this.parseClassLike({ declared: declared }) as ClassStatement;
    }

    private parseInterfaceStatement(declared: boolean = false): InterfaceStatement {
        const interfaceKeyword = this.tokens.read();
        if (interfaceKeyword?.type !== TokenType.IDENTIFIER || interfaceKeyword.value !== "interface") {
            this.fail("Expected interface declaration statement", this.tokenAt(interfaceKeyword));
        }

        const interfaceNameToken = this.tokens.read();
        if (interfaceNameToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected interface name after 'interface'", this.tokenAt(interfaceNameToken));
        }

        const typeParameters = this.parseTypeParameterList();

        let extendsTypes: Identifier[] | undefined;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "extends") {
            this.tokens.skip();
            extendsTypes = [];
            while (this.tokens.hasMore) {
                extendsTypes.push(this.parseTypeAnnotationNode());

                const separator = this.tokens.peek();
                if (separator?.type === TokenType.SYMBOL && separator.value === ",") {
                    this.tokens.skip();
                    continue;
                }
                break;
            }
        }

        const buildInterfaceStatement = (members: InterfaceMember[]): InterfaceStatement => {
            const statement: InterfaceStatement = new InterfaceStatement(this.buildIdentifierFromToken(interfaceNameToken), members);
            if (declared) {
                statement.declared = true;
            }
            if (typeParameters.length > 0) {
                statement.typeParameters = typeParameters;
            }
            if (extendsTypes && extendsTypes.length > 0) {
                statement.extendsTypes = extendsTypes;
            }
            return statement;
        };

        const openBrace = this.tokens.peek();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            if (this.language === "vexa") {
                return this.attachNodeBounds(buildInterfaceStatement([]), interfaceKeyword, this.getLastReadToken() ?? interfaceKeyword);
            }
            this.fail("Expected '{' to start interface body", this.tokenAt(openBrace));
        }
        this.tokens.skip();

        const members: InterfaceMember[] = [];
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close interface body", this.tokenAt(openBrace), "block");
            }
            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                return this.attachNodeBounds(buildInterfaceStatement(members), interfaceKeyword, this.getLastReadToken() ?? interfaceKeyword);
            }

            if (token?.type === TokenType.SYMBOL && token.value === ";") {
                this.tokens.skip();
                continue;
            }

            const anonymousCallTypeParameters = this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "<"
                ? this.parseTypeParameterList()
                : [];
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                const openParen = this.tokens.read()!;
                const parameters = this.parseFunctionParameters();
                const closeParen = this.tokens.read();
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    this.fail("Expected ')' after interface call signature parameters", this.tokenAt(closeParen));
                }

                let returnType: Identifier | undefined;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                    this.tokens.skip();
                    returnType = this.parseReturnTypeAnnotationNode();
                }

                const memberName = this.attachNodeBounds(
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
                members.push(this.attachNodeBounds(member, openParen, this.getLastReadToken() ?? openParen));
                this.consumeStatementSeparator("block", this.getLastReadToken());
                continue;
            }
            if (anonymousCallTypeParameters.length > 0) {
                this.fail("Expected '(' after interface call signature type parameters", this.tokenAt(this.tokens.peek()));
            }

            if (this.isUnsupportedInterfaceMemberStart()) {
                this.skipUnsupportedInterfaceMember();
                this.consumeOptionalTypeMemberSeparator();
                continue;
            }

            if (
                this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                this.tokens.peek()?.value === "readonly" &&
                this.peekToken(1) &&
                (
                    [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(this.peekToken(1)!.type)
                    || (this.peekToken(1)!.type === TokenType.SYMBOL && this.peekToken(1)!.value === "[")
                )
            ) {
                this.tokens.skip();
            }

            let propertyDeclarationKind: VariableDeclarationKind | undefined;
            let functionDeclarationKeyword: Token | undefined;
            if (this.language === "vexa" && this.tokens.peek()?.type === TokenType.IDENTIFIER && !this.classMemberModifierLooksLikeName()) {
                const keywordValue = this.tokens.peek()!.value;
                if (this.isVariableDeclarationKeyword(keywordValue)) {
                    propertyDeclarationKind = this.tokens.read()!.value as VariableDeclarationKind;
                } else if (this.isFunctionDeclarationKeyword(keywordValue)) {
                    functionDeclarationKeyword = this.tokens.read()!;
                }
            }

            let accessorKind: "get" | "set" | undefined;
            let memberNameToken = this.tokens.read();
            let computedMemberKey: Expr | undefined;
            let computedMemberCloseBracket: Token | undefined;
            let interfaceIndexSignatureType: Identifier | undefined;
            const interfaceMemberStartToken = memberNameToken;
            if (memberNameToken?.type === TokenType.SYMBOL && memberNameToken.value === "[") {
                const indexParameterToken = this.tokens.peek();
                const indexColonToken = this.peekToken(1);
                if (
                    indexParameterToken?.type === TokenType.IDENTIFIER &&
                    indexColonToken?.type === TokenType.SYMBOL &&
                    indexColonToken.value === ":"
                ) {
                    this.tokens.skip();
                    this.tokens.skip();
                    interfaceIndexSignatureType = this.parseTypeAnnotationNode();
                    computedMemberCloseBracket = this.tokens.read();
                    if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
                        this.fail("Expected ']' after interface index signature", this.tokenAt(computedMemberCloseBracket));
                    }
                } else {
                    computedMemberKey = this.parseExpressionOrThrow();
                    computedMemberCloseBracket = this.tokens.read();
                    if (computedMemberCloseBracket?.type !== TokenType.SYMBOL || computedMemberCloseBracket.value !== "]") {
                        this.fail("Expected ']' after computed interface member name", this.tokenAt(computedMemberCloseBracket));
                    }
                }
                memberNameToken = undefined;
            }
            if (
                memberNameToken?.type === TokenType.IDENTIFIER &&
                (memberNameToken.value === "get" || memberNameToken.value === "set") &&
                this.tokens.peek() &&
                [TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(this.tokens.peek()!.type)
            ) {
                accessorKind = memberNameToken.value as "get" | "set";
                memberNameToken = this.tokens.read();
            }
            if (
                !computedMemberKey &&
                !interfaceIndexSignatureType &&
                (!memberNameToken || ![TokenType.IDENTIFIER, TokenType.STRING, TokenType.NUMBER].includes(memberNameToken.type))
            ) {
                this.fail("Expected interface member name", this.tokenAt(memberNameToken));
            }
            let memberName = interfaceIndexSignatureType
                ? `[${interfaceIndexSignatureType.name}]`
                : computedMemberKey
                    ? `[${this.computedMemberKeyText(computedMemberKey)}]`
                    : typeTokenText(memberNameToken!);
            if (
                !computedMemberKey &&
                !interfaceIndexSignatureType &&
                memberNameToken?.type === TokenType.IDENTIFIER &&
                memberNameToken.value === "abstract" &&
                this.tokens.peek()?.type === TokenType.IDENTIFIER &&
                this.tokens.peek()?.value === "new"
            ) {
                memberNameToken = this.tokens.read()!;
                memberName = "constructor";
            } else if (!computedMemberKey && !interfaceIndexSignatureType && memberNameToken?.type === TokenType.IDENTIFIER && memberNameToken.value === "new") {
                memberName = "constructor";
            }
            let optionalMember = false;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "?") {
                this.tokens.skip();
                optionalMember = true;
            }

            const methodTypeParameters = this.parseTypeParameterList();
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                this.tokens.skip();
                const parameters = this.parseFunctionParameters();
                const closeParen = this.tokens.read();
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    this.fail("Expected ')' after interface method parameters", this.tokenAt(closeParen));
                }

                let returnType: Identifier | undefined;
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                    this.tokens.skip();
                    returnType = this.parseReturnTypeAnnotationNode();
                }

                const member: InterfaceMethodMember = new InterfaceMethodMember(computedMemberKey
                        ? this.buildComputedMemberIdentifier(computedMemberKey, computedMemberKey.firstToken, computedMemberCloseBracket!)
                        : this.attachNodeBounds(new Identifier(memberName), memberNameToken, memberNameToken), parameters);
                if (computedMemberKey) {
                    member.computed = true;
                    member.computedKey = computedMemberKey;
                }
                if (functionDeclarationKeyword) {
                    member.declarationKind = functionDeclarationKeyword.value as FunctionDeclarationKind;
                    this.attachNonEnumerableToken(member, "declarationKeywordToken", functionDeclarationKeyword);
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
                members.push(this.attachNodeBounds(
                    member,
                    functionDeclarationKeyword ?? memberNameToken,
                    this.getLastReadToken() ?? memberNameToken
                ));
                this.consumeStatementSeparator("block", this.getLastReadToken());
                continue;
            }

            if (computedMemberKey) {
                this.fail("Computed interface properties are not supported; computed interface members must be methods", this.tokenAt(computedMemberKey.firstToken));
            }

            if (methodTypeParameters.length > 0) {
                this.fail("Expected '(' after interface method type parameters", this.tokenAt(this.tokens.peek()));
            }

            if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":")) {
                this.fail("Expected ':' after interface property name", this.tokenAt(this.tokens.peek()));
            }
            this.tokens.skip();
            const propertyType = this.parseTypeAnnotationNode();
            const propertyMember: InterfacePropertyMember = new InterfacePropertyMember(this.attachNodeBounds(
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
                this.attachNodeBounds(
                    propertyMember,
                    interfaceMemberStartToken ?? interfaceIndexSignatureType?.firstToken ?? memberNameToken,
                    this.getLastReadToken() ?? interfaceMemberStartToken ?? interfaceIndexSignatureType?.lastToken ?? memberNameToken
                )
            );
            this.consumeStatementSeparator("block", this.getLastReadToken());
        }

        this.fail("Expected '}' to close interface body", this.tokenAt(openBrace), "block");
    }

    private isUnsupportedInterfaceMemberStart(): boolean {
        const token = this.tokens.peek();
        const next = this.peekToken(1);
        if (!token) {
            return false;
        }
        if (token.type === TokenType.SYMBOL && token.value === "<") {
            return true;
        }
        if (token.type === TokenType.SYMBOL && token.value === "[") {
            return !(this.isComputedInterfaceMethodStart() || this.isInterfaceIndexSignatureStart(0));
        }
        if (token.type === TokenType.IDENTIFIER && token.value === "readonly" && next?.type === TokenType.SYMBOL && next.value === "[") {
            return !this.isInterfaceIndexSignatureStart(1);
        }
        return false;
    }

    private isInterfaceIndexSignatureStart(bracketOffset: number): boolean {
        const identifierToken = this.peekToken(bracketOffset + 1);
        const colonToken = this.peekToken(bracketOffset + 2);
        return identifierToken?.type === TokenType.IDENTIFIER && colonToken?.type === TokenType.SYMBOL && colonToken.value === ":";
    }

    private isComputedInterfaceMethodStart(): boolean {
        let bracketDepth = 0;
        for (let offset = 0; this.peekToken(offset); offset += 1) {
            const token = this.peekToken(offset);
            if (!token) {
                return false;
            }
            if (token.type === TokenType.SYMBOL && token.value === "[") {
                bracketDepth += 1;
            } else if (token.type === TokenType.SYMBOL && token.value === "]") {
                bracketDepth -= 1;
                if (bracketDepth === 0) {
                    const after = this.peekToken(offset + 1);
                    return after?.type === TokenType.SYMBOL && after.value === "(";
                }
            }
        }
        return false;
    }

    private skipUnsupportedInterfaceMember(): void {
        let parenDepth = 0;
        let bracketDepth = 0;
        let braceDepth = 0;
        let angleDepth = 0;
        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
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
            this.tokens.skip();
        }
    }

    private consumeOptionalTypeMemberSeparator(): void {
        if (this.tokens.peek()?.type === TokenType.SYMBOL && (this.tokens.peek()?.value === ";" || this.tokens.peek()?.value === ",")) {
            this.tokens.skip();
        }
    }

    private parseBlockStatement(): BlockStatement {
        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start block statement", this.tokenAt(openBrace));
        }

        const body: Statement[] = [];

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close block statement", this.tokenAt(openBrace), "block");
            }

            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                return this.attachNodeBounds(new BlockStatement(body), openBrace, this.getLastReadToken() ?? openBrace);
            }

            const statementStartOffset = this.tokens.offset;
            const statement = this.parseStatement();
            if (!statement) {
                continue;
            }
            body.push(statement);

            try {
                const previousToken =
                    this.tokens.offset > statementStartOffset
                        ? this.tokens.items[this.tokens.offset - 1]
                        : undefined;
                this.consumeStatementSeparator("block", previousToken, statement);
            } catch (error) {
                this.emitErrorFrom(error);
                if (error instanceof ParseError) {
                    this.recover(error.recoveryHint, error.token);
                } else {
                    this.recover();
                }
            }
        }

        this.fail("Expected '}' to close block statement", this.tokenAt(openBrace), "block");
    }

    private parseWhileStatement(): WhileStatement {
        const whileKeyword = this.tokens.read();
        if (whileKeyword?.type !== TokenType.IDENTIFIER || whileKeyword.value !== "while") {
            this.fail("Expected 'while' statement", this.tokenAt(whileKeyword));
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'while'", this.tokenAt(openParen));
        }

        const condition = this.parseExpressionOrThrow();

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after while condition", this.tokenAt(closeParen));
        }

        const body = this.parseStatementOrThrow();
        return this.attachNodeBounds(new WhileStatement(condition, body), whileKeyword, this.getLastReadToken() ?? whileKeyword);
    }

    private parseWithStatement(): WithStatement {
        const withKeyword = this.tokens.read();
        if (withKeyword?.type !== TokenType.IDENTIFIER || withKeyword.value !== "with") {
            this.fail("Expected 'with' statement", this.tokenAt(withKeyword));
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'with'", this.tokenAt(openParen));
        }

        const object = this.parseExpressionOrThrow();

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after with object expression", this.tokenAt(closeParen));
        }

        const body = this.parseStatementOrThrow();
        return this.attachNodeBounds(new WithStatement(object, body), withKeyword, this.getLastReadToken() ?? withKeyword);
    }

    private parseDoWhileStatement(): DoWhileStatement {
        const doKeyword = this.tokens.read();
        if (doKeyword?.type !== TokenType.IDENTIFIER || doKeyword.value !== "do") {
            this.fail("Expected 'do' statement", this.tokenAt(doKeyword));
        }

        const body = this.parseStatementOrThrow();

        const whileKeyword = this.tokens.read();
        if (whileKeyword?.type !== TokenType.IDENTIFIER || whileKeyword.value !== "while") {
            this.fail("Expected 'while' after do-statement body", this.tokenAt(whileKeyword));
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'while'", this.tokenAt(openParen));
        }

        const condition = this.parseExpressionOrThrow();

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after do-while condition", this.tokenAt(closeParen));
        }

        return this.attachNodeBounds(new DoWhileStatement(body, condition), doKeyword, this.getLastReadToken() ?? doKeyword);
    }

    private parseForStatement(comprehensionBody: boolean = false): ForStatement {
        const forKeyword = this.tokens.read();
        if (forKeyword?.type !== TokenType.IDENTIFIER || forKeyword.value !== "for") {
            this.fail("Expected 'for' statement", this.tokenAt(forKeyword));
        }

        let awaitModifier = false;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "await") {
            awaitModifier = true;
            this.tokens.skip();
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'for'", this.tokenAt(openParen));
        }

        let initializer: VarStatement | Expr | undefined;
        if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ";")) {
            if (this.startsVariableDeclaration()) {
                initializer = this.parseVarStatement();
            } else if (this.startsForTarget()) {
                const token = this.tokens.peek()!;
                initializer = token.value === "{" || token.value === "["
                    ? this.parseAssignmentPattern(this.tokens.read()!)
                    : this.parsePostfix();
            } else {
                initializer = this.parseExpressionOrThrow();
            }
        }

        const maybeIterationKeyword = this.tokens.peek();
        if (
            maybeIterationKeyword?.type === TokenType.IDENTIFIER &&
            (maybeIterationKeyword.value === "in" || maybeIterationKeyword.value === "of")
        ) {
            if (!initializer) {
                this.fail(
                    "Expected iterator declaration before for-in/of keyword",
                    this.tokenAt(maybeIterationKeyword)
                );
            }

            if (initializer instanceof VarStatement) {
                const iteratorDeclaration = initializer as VarStatement;
                if (iteratorDeclaration.declarations && iteratorDeclaration.declarations.length > 1) {
                    this.fail("for-in/of supports a single iterator declaration", iteratorDeclaration.firstToken);
                }
                if (iteratorDeclaration.initializer) {
                    this.fail("for-in/of iterator declaration cannot have an initializer", iteratorDeclaration.firstToken);
                }
            } else {
                if (this.language === "vexa" && !(initializer instanceof Identifier || initializer instanceof MemberExpression ||
                    initializer instanceof ObjectLiteral || initializer instanceof ArrayLiteral)) {
                    this.fail("Expected identifier iterator in VexaScript for-in/of statement", initializer.firstToken);
                }
            }

            this.tokens.skip();
            const iterable = this.parseExpressionOrThrow();

            const closeParen = this.tokens.read();
            if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                this.fail("Expected ')' after for-in/of iterable expression", this.tokenAt(closeParen));
            }

            let body: Statement;
            if (comprehensionBody) {
                this.arrayComprehensionBodyDepth += 1;
                try {
                    const expression = this.parseAssignment();
                    body = this.attachNodeBounds(
                        new ExprStatement(expression),
                        expression.firstToken,
                        expression.lastToken
                    );
                } finally {
                    this.arrayComprehensionBodyDepth -= 1;
                }
            } else {
                body = this.parseStatementOrThrow();
            }
            return this.attachNodeBounds(new ForStatement(
                body,
                awaitModifier || undefined,
                maybeIterationKeyword.value as "in" | "of",
                initializer,
                iterable
            ), forKeyword, this.getLastReadToken() ?? forKeyword);
        }

        const firstSemicolon = this.tokens.read();
        if (firstSemicolon?.type !== TokenType.SYMBOL || firstSemicolon.value !== ";") {
            this.fail("Expected ';' after for initializer", this.tokenAt(firstSemicolon));
        }

        let condition: Expr | undefined;
        if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ";")) {
            condition = this.parseExpressionOrThrow();
        }

        const secondSemicolon = this.tokens.read();
        if (secondSemicolon?.type !== TokenType.SYMBOL || secondSemicolon.value !== ";") {
            this.fail("Expected ';' after for condition", this.tokenAt(secondSemicolon));
        }

        let update: Expr | undefined;
        if (!(this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ")")) {
            update = this.parseExpressionOrThrow();
        }

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after for update", this.tokenAt(closeParen));
        }

        const body = this.parseStatementOrThrow();
        const statement: ForStatement = new ForStatement(body, awaitModifier || undefined);
        if (initializer) {
            statement.initializer = initializer;
        }
        if (condition) {
            statement.condition = condition;
        }
        if (update) {
            statement.update = update;
        }

        return this.attachNodeBounds(statement, forKeyword, this.getLastReadToken() ?? forKeyword);
    }

    private parseIfStatement(): IfStatement {
        const ifKeyword = this.tokens.read();
        if (ifKeyword?.type !== TokenType.IDENTIFIER || ifKeyword.value !== "if") {
            this.fail("Expected 'if' statement", this.tokenAt(ifKeyword));
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'if'", this.tokenAt(openParen));
        }

        const condition = this.parseExpressionOrThrow();

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after if condition", this.tokenAt(closeParen));
        }

        const thenBranch = this.parseIfBranch();
        let elseBranch: Statement | undefined;
        if (
            this.tokens.peek()?.type === TokenType.SYMBOL &&
            this.tokens.peek()?.value === ";" &&
            this.peekToken(1)?.type === TokenType.IDENTIFIER &&
            this.peekToken(1)?.value === "else"
        ) {
            this.tokens.skip();
        }
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "else") {
            this.tokens.skip();
            elseBranch = this.parseIfBranch();
        }

        const statement: IfStatement = new IfStatement(condition, thenBranch);
        if (elseBranch) {
            statement.elseBranch = elseBranch;
        }
        return this.attachNodeBounds(statement, ifKeyword, this.getLastReadToken() ?? ifKeyword);
    }

    private parseIfBranch(): Statement {
        if (this.arrayComprehensionBodyDepth === 0 && this.arrayLiteralElementDepth === 0) {
            return this.parseStatementOrThrow();
        }
        const token = this.tokens.peek();
        if (token?.type === TokenType.SYMBOL && token.value === "{") {
            const previousDepth = this.arrayComprehensionBodyDepth;
            const previousArrayElementDepth = this.arrayLiteralElementDepth;
            this.arrayComprehensionBodyDepth = 0;
            this.arrayLiteralElementDepth = 0;
            try {
                return this.parseStatementOrThrow();
            } finally {
                this.arrayComprehensionBodyDepth = previousDepth;
                this.arrayLiteralElementDepth = previousArrayElementDepth;
            }
        }
        const expression = this.parseAssignment();
        return this.attachNodeBounds(
            new ExprStatement(expression),
            expression.firstToken,
            expression.lastToken
        );
    }

    private parseSwitchStatement(): SwitchStatement {
        const switchKeyword = this.tokens.read();
        if (switchKeyword?.type !== TokenType.IDENTIFIER || switchKeyword.value !== "switch") {
            this.fail("Expected 'switch' statement", this.tokenAt(switchKeyword));
        }

        const openParen = this.tokens.read();
        if (openParen?.type !== TokenType.SYMBOL || openParen.value !== "(") {
            this.fail("Expected '(' after 'switch'", this.tokenAt(openParen));
        }

        const discriminant = this.parseExpressionOrThrow();

        const closeParen = this.tokens.read();
        if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
            this.fail("Expected ')' after switch discriminant", this.tokenAt(closeParen));
        }

        const openBrace = this.tokens.read();
        if (openBrace?.type !== TokenType.SYMBOL || openBrace.value !== "{") {
            this.fail("Expected '{' to start switch body", this.tokenAt(openBrace));
        }

        const cases: SwitchCase[] = [];
        let currentCase: SwitchCase | undefined;

        while (this.tokens.hasMore) {
            const token = this.tokens.peek();
            if (isEofToken(token)) {
                this.fail("Expected '}' to close switch statement", this.tokenAt(openBrace), "switch");
            }

            if (token?.type === TokenType.SYMBOL && token.value === "}") {
                this.tokens.skip();
                return this.attachNodeBounds(new SwitchStatement(discriminant, cases), switchKeyword, this.getLastReadToken() ?? switchKeyword);
            }

            if (token?.type === TokenType.SYMBOL && token.value === ";") {
                this.tokens.skip();
                continue;
            }

            if (token?.type === TokenType.IDENTIFIER && token.value === "case") {
                const caseKeyword = this.tokens.read();
                const test = this.parseExpressionOrThrow();
                const colon = this.tokens.read();
                if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                    this.fail("Expected ':' after switch case expression", this.tokenAt(colon));
                }

                const branch = this.attachNodeBounds(new SwitchCase([], test), caseKeyword, this.getLastReadToken() ?? caseKeyword);
                cases.push(branch);
                currentCase = branch;
                continue;
            }

            if (token?.type === TokenType.IDENTIFIER && token.value === "default") {
                const defaultKeyword = this.tokens.read();
                const colon = this.tokens.read();
                if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
                    this.fail("Expected ':' after switch default", this.tokenAt(colon));
                }

                const branch = this.attachNodeBounds(new SwitchCase([]), defaultKeyword, this.getLastReadToken() ?? defaultKeyword);
                cases.push(branch);
                currentCase = branch;
                continue;
            }

            if (!currentCase) {
                this.fail("Expected 'case', 'default', or '}' in switch body", this.tokenAt(token), "switch");
            }

            const statementStartOffset = this.tokens.offset;
            const statement = this.parseStatement();
            if (!statement) {
                continue;
            }
            currentCase.consequent.push(statement);

            try {
                const previousToken =
                    this.tokens.offset > statementStartOffset
                        ? this.tokens.items[this.tokens.offset - 1]
                        : undefined;
                this.consumeSwitchStatementSeparator(previousToken);
            } catch (error) {
                this.emitErrorFrom(error);
                if (error instanceof ParseError) {
                    this.recover(error.recoveryHint, error.token);
                } else {
                    this.recover();
                }
            }
        }

        this.fail("Expected '}' to close switch statement", this.tokenAt(openBrace), "switch");
    }

    private parseLabeledStatement(): LabeledStatement {
        const labelToken = this.tokens.read();
        if (labelToken?.type !== TokenType.IDENTIFIER) {
            this.fail("Expected label identifier", this.tokenAt(labelToken));
        }

        const colon = this.tokens.read();
        if (colon?.type !== TokenType.SYMBOL || colon.value !== ":") {
            this.fail("Expected ':' after statement label", this.tokenAt(colon));
        }

        const body = this.parseStatementOrThrow();
        return this.attachNodeBounds(new LabeledStatement(this.buildIdentifierFromToken(labelToken), body), labelToken, this.getLastReadToken() ?? labelToken);
    }

    private parseReturnStatement(): ReturnStatement {
        const returnKeyword = this.tokens.read();
        if (returnKeyword?.type !== TokenType.IDENTIFIER || returnKeyword.value !== "return") {
            this.fail("Expected 'return' statement", this.tokenAt(returnKeyword));
        }

        const next = this.tokens.peek();
        if (!next) {
            return this.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
        }
        if (isEofToken(next)) {
            return this.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
        }
        if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
            return this.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
        }
        if (hasLineBreakBetween(returnKeyword, next)) {
            return this.attachNodeBounds(new ReturnStatement(), returnKeyword, returnKeyword);
        }

        return this.attachNodeBounds(new ReturnStatement(this.parseExpressionOrThrow()), returnKeyword, this.getLastReadToken() ?? returnKeyword);
    }

    private parseContinueStatement(): ContinueStatement {
        const continueKeyword = this.tokens.read();
        if (continueKeyword?.type !== TokenType.IDENTIFIER || continueKeyword.value !== "continue") {
            this.fail("Expected 'continue' statement", this.tokenAt(continueKeyword));
        }
        const next = this.tokens.peek();
        if (next?.type === TokenType.IDENTIFIER && !hasLineBreakBetween(continueKeyword, next)) {
            const labelToken = this.tokens.read()!;
            return this.attachNodeBounds(new ContinueStatement(this.buildIdentifierFromToken(labelToken)), continueKeyword, labelToken);
        }
        return this.attachNodeBounds(new ContinueStatement(), continueKeyword, continueKeyword);
    }

    private parseBreakStatement(): BreakStatement {
        const breakKeyword = this.tokens.read();
        if (breakKeyword?.type !== TokenType.IDENTIFIER || breakKeyword.value !== "break") {
            this.fail("Expected 'break' statement", this.tokenAt(breakKeyword));
        }
        const next = this.tokens.peek();
        if (next?.type === TokenType.IDENTIFIER && !hasLineBreakBetween(breakKeyword, next)) {
            const labelToken = this.tokens.read()!;
            return this.attachNodeBounds(new BreakStatement(this.buildIdentifierFromToken(labelToken)), breakKeyword, labelToken);
        }
        return this.attachNodeBounds(new BreakStatement(), breakKeyword, breakKeyword);
    }

    private parseThrowStatement(): ThrowStatement {
        const throwKeyword = this.tokens.read();
        if (throwKeyword?.type !== TokenType.IDENTIFIER || throwKeyword.value !== "throw") {
            this.fail("Expected 'throw' statement", this.tokenAt(throwKeyword));
        }

        const next = this.tokens.peek();
        if (!next || isEofToken(next) || hasLineBreakBetween(throwKeyword, next)) {
            this.fail("Expected expression after 'throw'", this.tokenAt(next));
        }
        if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
            this.fail("Expected expression after 'throw'", this.tokenAt(next));
        }

        const expression = this.parseExpressionOrThrow();
        return this.attachNodeBounds(new ThrowStatement(expression), throwKeyword, this.getLastReadToken() ?? throwKeyword);
    }

    private parseDeferStatement(): DeferStatement {
        const deferKeyword = this.tokens.read();
        if (deferKeyword?.type !== TokenType.IDENTIFIER || deferKeyword.value !== "defer") {
            this.fail("Expected 'defer' statement", this.tokenAt(deferKeyword));
        }

        const next = this.tokens.peek();
        if (!next || isEofToken(next) || hasLineBreakBetween(deferKeyword, next)) {
            this.fail("Expected expression after 'defer'", this.tokenAt(next));
        }
        if (next.type === TokenType.SYMBOL && (next.value === ";" || next.value === "}")) {
            this.fail("Expected expression after 'defer'", this.tokenAt(next));
        }

        const expression = this.parseExpressionOrThrow();
        return this.attachNodeBounds(new DeferStatement(expression), deferKeyword, this.getLastReadToken() ?? deferKeyword);
    }


    private parseDebuggerStatement(): DebuggerStatement {
        const debuggerKeyword = this.tokens.read();
        if (debuggerKeyword?.type !== TokenType.IDENTIFIER || debuggerKeyword.value !== "debugger") {
            this.fail("Expected 'debugger' statement", this.tokenAt(debuggerKeyword));
        }
        return this.attachNodeBounds(new DebuggerStatement(), debuggerKeyword, debuggerKeyword);
    }

    private parseTryStatement(): TryStatement {
        const tryKeyword = this.tokens.read();
        if (tryKeyword?.type !== TokenType.IDENTIFIER || tryKeyword.value !== "try") {
            this.fail("Expected 'try' statement", this.tokenAt(tryKeyword));
        }

        const tryBlock = this.parseBlockStatement();

        let catchClause: CatchClause | undefined;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "catch") {
            const catchKeyword = this.tokens.read();
            let parameter: BindingName | undefined;
            let typeAnnotation: Identifier | undefined;
            if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === "(") {
                this.tokens.skip();
                parameter = this.parseBindingName();
                if (this.tokens.peek()?.type === TokenType.SYMBOL && this.tokens.peek()?.value === ":") {
                    this.tokens.skip();
                    typeAnnotation = this.parseTypeAnnotationNode();
                }
                const closeParen = this.tokens.read();
                if (closeParen?.type !== TokenType.SYMBOL || closeParen.value !== ")") {
                    this.fail("Expected ')' after catch parameter", this.tokenAt(closeParen));
                }
            }

            const catchBody = this.parseBlockStatement();
            catchClause = new CatchClause(catchBody, parameter, typeAnnotation);
            this.attachNodeBounds(catchClause, catchKeyword, catchBody.lastToken ?? this.getLastReadToken() ?? catchKeyword);
        }

        let finallyBlock: BlockStatement | undefined;
        if (this.tokens.peek()?.type === TokenType.IDENTIFIER && this.tokens.peek()?.value === "finally") {
            this.tokens.skip();
            finallyBlock = this.parseBlockStatement();
        }

        if (!catchClause && !finallyBlock) {
            this.fail("Expected 'catch' or 'finally' after try block", this.tokenAt());
        }

        const statement: TryStatement = new TryStatement(tryBlock);
        if (catchClause) {
            statement.catchClause = catchClause;
        }
        if (finallyBlock) {
            statement.finallyBlock = finallyBlock;
        }
        return this.attachNodeBounds(statement, tryKeyword, this.getLastReadToken() ?? tryKeyword);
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
