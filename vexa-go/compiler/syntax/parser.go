package syntax

import (
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

const CharacterLiteralLengthError = "Character literals must contain exactly one Unicode code point; remove # for strings"

type Error struct {
	Message string
	Token   lexer.Token
}

func (e *Error) Error() string { return e.Message }

type parser struct {
	tokens                 *lexer.TokenBuffer
	index                  int
	typeClosePrefix        int
	depth                  int
	doBodyDepth            int
	ambientDepth           int
	formatTypeAssignment   bool
	inAssignmentPattern    bool
	armDepth               int
	suppressTrailingLambda int
	suppressChain          int
	pipeTopic              *bool
	jsxEnabled             bool
	typeScript             bool
	declarationFile        bool
	editorRecovery         bool
	importExpression       bool
	recovered              []*Error
}

type parseMode uint8

const (
	strictSource parseMode = iota
	formatSource
	declarationSource
	editorSource
)

func Parse(source string, options lexer.Options) (*Program, error) {
	return parse(source, options, strictSource)
}

// ParseForCompilation retains source tokens only when diagnostics need them.
func ParseForCompilation(source string, options lexer.Options) (*Program, error) {
	program, err := Parse(source, options)
	if err != nil {
		return nil, err
	}
	program.lazyTokens = &lazyProgramTokens{source: source, options: options}
	program.tokens = nil
	return program, nil
}

// ParseForFormatting can recover a missing space between a type argument list and an assignment.
func ParseForFormatting(source string, options lexer.Options) (*Program, error) {
	return parse(source, options, formatSource)
}

// ParseDeclarations preserves complete declarations before a syntax error in a declaration file.
func ParseDeclarations(source string) *Program {
	program, _ := parse(source, lexer.Options{TypeScript: true}, declarationSource)
	return program
}

// ParseForEditor recovers incomplete statements and literals during editing.
func ParseForEditor(source string, options lexer.Options) (*Program, error) {
	return parse(source, options, editorSource)
}

func parse(source string, options lexer.Options, mode parseMode) (program *Program, err error) {
	tokens, err := lexer.TokenizeBuffer(source, options)
	if err != nil {
		return nil, err
	}
	p := parser{
		tokens: tokens, jsxEnabled: options.JSX, typeScript: options.TypeScript,
		formatTypeAssignment: mode == formatSource, declarationFile: mode == declarationSource, editorRecovery: mode == editorSource,
	}
	start := p.position()
	body := make([]Node, 0)
	defer func() {
		if failure := recover(); failure != nil {
			if parseError, ok := failure.(*Error); ok {
				err = parseError
				if mode == declarationSource {
					program = &Program{Base: p.location(ProgramKind, start), Body: body, TypeScript: options.TypeScript, tokens: tokens, importExpression: p.importExpression}
				}
			} else {
				panic(failure)
			}
		}
	}()
	for p.tokens.KindAt(p.index) != lexer.EndOfFile {
		if !p.editorRecovery {
			body = append(body, p.fileStatement())
		} else if statement := p.editorStatement(); statement != nil {
			body = append(body, statement)
		}
	}
	return &Program{Base: p.location(ProgramKind, start), Body: body, TypeScript: options.TypeScript, RecoveredErrors: p.recovered, tokens: tokens, importExpression: p.importExpression}, nil
}

// A failed statement must not leak its pipeline, lambda or declaration
// context into later declarations. Retain the cursor, restoring other state.
func (p *parser) editorStatement() (statement Node) {
	before := *p
	defer func() {
		if failure := recover(); failure != nil {
			problem, ok := failure.(*Error)
			if !ok {
				panic(failure)
			}
			cursor := p.index
			*p = before
			p.index = cursor
			p.recovered = append(p.recovered, problem)
			p.resumeAfterError(before.index, problem.Token.Range.Start.Line)
		}
	}()
	return p.fileStatement()
}

func (p *parser) fileStatement() Node {
	if p.typeScript || !p.is("private") || p.lookahead(1).Range.Start.Line != p.position().Line {
		return p.listStatement()
	}
	start := p.position()
	p.advance()
	if !p.startsFunction() && !((p.is("sync") || p.is("async")) && p.functionKeyword(p.lookahead(1))) &&
		!p.startsVariable() && !p.startsClass(p.index) && !p.is("enum") && !p.is("namespace") &&
		!p.is("module") && !(p.is("type") && p.lookahead(1).Kind == lexer.Identifier) && !p.is("interface") {
		p.index--
		return p.listStatement()
	}
	decl := p.listStatement()
	meta := decl.(interface{ Metadata() *Base }).Metadata()
	meta.Range.Start = start
	if meta.AnnotationMetadata == nil {
		meta.AnnotationMetadata = &AnnotationMetadata{}
	}
	meta.FilePrivate = true
	return decl
}

func (p *parser) resumeAfterError(start, line int) {
	depth := 0
	for p.tokens.KindAt(p.index) != lexer.EndOfFile {
		token := p.peek()
		if depth == 0 && p.index > start && token.Range.Start.Line > line && token.Kind == lexer.Identifier {
			switch token.Value.String() {
			case "let", "var", "val", "const", "fun", "fn", "func", "function", "enum", "declare",
				"export", "class", "if", "for", "while", "with", "do", "switch", "try", "catch",
				"finally", "defer", "return", "throw", "break", "continue", "debugger", "case", "default":
				return
			}
		}
		p.advance()
		if token.Kind != lexer.Symbol {
			continue
		}
		switch token.Value.String() {
		case "(", "[", "{":
			depth++
		case ")", "]", "}":
			if depth > 0 {
				depth--
			} else if token.Value.String() == "}" {
				return
			}
		case ";":
			if depth == 0 {
				return
			}
		}
	}
}

func (p *parser) peek() lexer.Token {
	token := p.tokens.At(p.index)
	if p.typeClosePrefix != 0 {
		token.Value = token.Value[p.typeClosePrefix:]
		token.Range.Start = p.position()
		token.LeadingComments = nil
	}
	return token
}

func (p *parser) lookahead(offset int) lexer.Token {
	return p.tokens.At(min(p.index+offset, p.tokens.Len()-1))
}

func (p *parser) tokenAfterIs(value string) bool {
	next := p.lookahead(1)
	return (next.Kind == lexer.Identifier || next.Kind == lexer.Symbol) && next.Value.String() == value
}

func (p *parser) value() string {
	return p.tokens.TextAt(p.index)[p.typeClosePrefix:].String()
}

func (p *parser) position() lexer.Position {
	start := p.tokens.StartAt(p.index)
	start.Offset += p.typeClosePrefix
	start.Column += p.typeClosePrefix
	return start
}

func (p *parser) advance() lexer.Token {
	token := p.peek()
	if token.Kind != lexer.EndOfFile {
		p.index++
		p.typeClosePrefix = 0
	}
	return token
}

func (p *parser) is(value string) bool {
	kind := p.tokens.KindAt(p.index)
	if kind != lexer.Identifier && kind != lexer.Symbol {
		return false
	}
	units := p.tokens.TextAt(p.index)[p.typeClosePrefix:]
	for index, unit := range units {
		if unit >= 128 {
			return units.String() == value
		}
		if index >= len(value) || byte(unit) != value[index] {
			return false
		}
	}
	return len(units) == len(value)
}

func (p *parser) take(value string) bool {
	if !p.is(value) {
		return false
	}
	p.advance()
	return true
}

func (p *parser) expect(value string) {
	if !p.take(value) {
		p.fail("Expected '" + value + "'")
	}
}

func (p *parser) fail(message string) {
	panic(&Error{Message: message, Token: p.peek()})
}

func (p *parser) previousEnd() lexer.Position {
	if p.typeClosePrefix != 0 {
		return p.position()
	}
	return p.tokens.EndAt(p.index - 1)
}

func (p *parser) location(kind Kind, start lexer.Position) Base {
	end := start
	if p.index > 0 || p.typeClosePrefix != 0 {
		if previous := p.previousEnd(); previous.Offset >= start.Offset {
			end = previous
		}
	}
	return Base{Kind: kind, Range: lexer.Range{Start: start, End: end}}
}

// A cap also bounds recursion for adversarial nesting in editor buffers.
func (p *parser) enter() {
	p.depth++
	if p.depth > 2048 {
		p.fail("Expression or statement is nested too deeply")
	}
}

func (p *parser) identifier() *Identifier {
	token := p.peek()
	if token.Kind != lexer.Identifier {
		p.fail("Expected identifier")
	}
	p.advance()
	return &Identifier{Base{Kind: IdentifierKind, Range: token.Range}, token.Value.String()}
}

func (p *parser) memberIdentifier() *Identifier {
	start := p.position()
	if p.is("#") && p.lookahead(1).Kind == lexer.Identifier {
		p.advance()
		name := p.identifier()
		return &Identifier{p.location(IdentifierKind, start), "#" + name.Name}
	}
	return p.identifier()
}

func (p *parser) statement() Node {
	p.enter()
	defer func() { p.depth-- }()

	start := p.position()
	next := p.lookahead(1)
	switch {
	case p.is("import") && !p.startsImportExpression():
		return p.importStatement()
	case p.is("@"):
		return p.annotatedStatement()
	case p.is("annotation") && next.Kind == lexer.Identifier && (!p.typeScript || next.Range.Start.Line == start.Line):
		p.advance()
		return p.annotationStatement(start)
	case p.startsClass(p.index):
		return p.classStatement(p.ambientDepth > 0)
	case p.is("declare") && p.startsClass(p.index+1):
		p.advance()
		return p.classStatement(true)
	case p.is("type") && next.Kind == lexer.Identifier:
		p.advance()
		return p.typeAlias(start)
	case p.is("declare") && p.tokenAfterIs("type"):
		p.advance()
		p.advance()
		alias := p.typeAlias(start)
		alias.Declared = true
		return alias
	case p.take("interface"):
		return p.interfaceStatement(start)
	case p.is("declare") && p.tokenAfterIs("interface"):
		p.advance()
		p.advance()
		decl := p.interfaceStatement(start)
		decl.Declared = true
		return decl
	case p.is("declare") && (p.tokenAfterIs("namespace") || p.tokenAfterIs("module") || p.tokenAfterIs("global")):
		p.advance()
		return p.namespaceStatement(start, true)
	case (p.is("namespace") || p.is("module")) && next.Kind == lexer.Identifier:
		return p.namespaceStatement(start, p.ambientDepth > 0)
	case p.is("enum") || p.is("const") && p.tokenAfterIs("enum"):
		return p.enumStatement(start, false)
	case p.is("declare") && (p.tokenAfterIs("enum") || p.tokenAfterIs("const") &&
		p.lookahead(2).Value.String() == "enum"):
		p.advance()
		return p.enumStatement(start, true)
	case p.is("declare") && next.Kind == lexer.Identifier && p.canStartVariable(next.Value.String()):
		p.advance()
		node := p.variable(start, true)
		p.endStatement()
		return node
	case p.startsVariable():
		node := p.variable(start, p.ambientDepth > 0)
		p.endStatement()
		return node
	case p.startsFunction() || (p.is("async") || !p.typeScript && p.is("sync")) && p.functionKeyword(next):
		return p.function(start, p.ambientDepth > 0)
	case p.is("declare") && p.functionKeyword(next):
		prefix := p.advance()
		function := p.function(start, true)
		if len(function.Comments) == 0 {
			function.Comments = prefix.Comments()
		}
		return function
	case p.take("return"):
		node := p.returnExpression(start)
		p.endStatement()
		return node
	case p.typeScript && !p.declarationFile && p.ambientDepth > 0 && p.is("export") && p.tokenAfterIs("="):
		p.advance()
		p.advance()
		expression := p.sequenceExpression()
		node := &Expression{p.location(ExpressionStatement, start), expression}
		p.endStatement()
		return node
	case p.take("export"):
		return p.exportStatement(start)
	case p.take("if"):
		p.expect("(")
		condition := p.expression(1)
		p.expect(")")
		thenBranch := p.statement()
		var elseBranch Node
		if p.take("else") {
			elseBranch = p.statement()
		}
		return &If{p.location(IfStatement, start), condition, thenBranch, elseBranch}
	case p.take("while"):
		p.expect("(")
		condition := p.expression(1)
		p.expect(")")
		body := p.statement()
		return &While{p.location(WhileStatement, start), condition, body}
	case p.is("with") && p.tokenAfterIs("("):
		p.advance()
		p.expect("(")
		object := p.sequenceExpression()
		p.expect(")")
		body := p.statement()
		return &With{p.location(WithStatement, start), body, object}
	case p.take("do"):
		previous := p.doBodyDepth
		p.doBodyDepth = p.depth + 1
		body := p.statement()
		p.doBodyDepth = previous
		p.expect("while")
		p.expect("(")
		condition := p.expression(1)
		p.expect(")")
		p.take(";")
		return &DoWhile{p.location(DoWhileStatement, start), body, condition}
	case p.take("for"):
		return p.forStatement(start)
	case p.take("switch"):
		return p.switchStatement(start)
	case p.take("try"):
		return p.tryStatement(start)
	case p.take("throw"):
		return p.keywordExpression(start, ThrowStatement, "throw")
	case !p.typeScript && (next.Kind == lexer.Identifier || p.tokenAfterIs("{")) && p.take("defer"):
		return p.keywordExpression(start, DeferStatement, "defer")
	case p.take("break"):
		return p.branchStatement(BreakStatement, start)
	case p.take("continue"):
		return p.branchStatement(ContinueStatement, start)
	case p.tokens.KindAt(p.index) == lexer.Identifier && p.tokenAfterIs(":"):
		label := p.identifier()
		p.expect(":")
		body := p.statement()
		return &Label{p.location(LabeledStatement, start), label, body}
	case p.is("{"):
		return p.block()
	case p.take("debugger"):
		node := p.location(DebuggerStatement, start)
		p.endStatement()
		return node
	case p.take(";"):
		return p.location(EmptyStatement, start)
	}
	expression := p.expression(1)
	node := &Expression{p.location(ExpressionStatement, start), expression}
	p.endStatement()
	return node
}

func (p *parser) startsVariable() bool {
	if p.tokens.KindAt(p.index) != lexer.Identifier || !p.canStartVariable(p.value()) {
		return false
	}
	if !p.is("val") {
		return true
	}
	next := p.lookahead(1)
	return next.Kind == lexer.Identifier || p.tokenAfterIs("{") || p.tokenAfterIs("<") && !p.startsGenericCall() ||
		p.tokenAfterIs("[") && next.Range.Start.Offset > p.peek().Range.End.Offset
}

func (p *parser) startsFunction() bool {
	if !p.functionKeyword(p.peek()) {
		return false
	}
	if p.is("function") {
		return true
	}
	if p.tokenAfterIs("<") {
		return !p.startsGenericCall()
	}
	return p.tokens.KindAt(min(p.index+1, p.tokens.Len()-1)) == lexer.Identifier || p.tokenAfterIs("*")
}

func (p *parser) startsGenericCall() bool {
	probe := *p
	probe.advance()
	return probe.typeArgumentsFollowedBy("(") != nil
}

func (p *parser) canStartVariable(keyword string) bool {
	return keyword == "let" || keyword == "var" || keyword == "const" || !p.typeScript && keyword == "val"
}

func (p *parser) listStatement() Node {
	statement := p.statement()
	previous := p.tokens.At(p.index - 1)
	base, _ := statement.(Base)
	if base.Kind == EmptyStatement || previous.Kind != lexer.Symbol || previous.Value.String() != ";" {
		p.take(";")
	}
	return statement
}

func (p *parser) startsClass(index int) bool {
	token := p.tokens.At(min(index, p.tokens.Len()-1))
	if token.Kind == lexer.Identifier && token.Value.String() == "abstract" {
		token = p.tokens.At(min(index+1, p.tokens.Len()-1))
	}
	return token.Kind == lexer.Identifier && token.Value.String() == "class"
}

func (p *parser) endStatement() {
	if p.take(";") || p.tokens.KindAt(p.index) == lexer.EndOfFile || p.is("}") || p.is("else") ||
		p.doBodyDepth == p.depth && p.is("while") {
		return
	}
	if p.position().Line <= p.previousEnd().Line {
		p.fail(fmt.Sprintf("Unexpected token '%s' after statement", p.value()))
	}
}

func (p *parser) block() *Block {
	start := p.position()
	p.expect("{")
	return p.blockContents(start)
}

func (p *parser) blockContents(start lexer.Position) *Block {
	body := make([]Node, 0)
	for !p.take("}") {
		if p.tokens.KindAt(p.index) == lexer.EndOfFile {
			p.fail("Expected '}'")
		}
		body = append(body, p.listStatement())
	}
	return &Block{p.location(BlockStatement, start), body}
}

func (p *parser) functionKeyword(token lexer.Token) bool {
	if token.Kind != lexer.Identifier {
		return false
	}
	keyword := token.Value.String()
	return keyword == "function" || !p.typeScript && (keyword == "fun" || keyword == "fn" || keyword == "func")
}

func (p *parser) function(start lexer.Position, declared bool) *Function {
	comments := p.peek().Comments()
	async := p.take("async")
	synchronous := !async && p.take("sync")
	switch p.value() {
	case "fn", "fun", "func", "function":
	default:
		p.fail("Expected function declaration")
	}
	declaration := p.advance().Value.String()
	generator := p.take("*")
	var typeParameters []*TypeParameter
	if p.take("<") {
		typeParameters = p.typeParameters()
	}
	name := p.identifier()
	var receiver *Identifier
	var arguments []*Identifier
	name, arguments = p.receiverTypeSuffix(name)
	if p.is("<") {
		arguments = p.typeArgumentsFollowedBy(".")
	}
	if p.take(".") {
		receiver, name = name, p.identifier()
	}
	name, operator := p.overloadedName(name)
	if p.take("<") {
		typeParameters = append(typeParameters, p.typeParameters()...)
	}
	parameters := p.parameters()
	returnType := p.returnAnnotation()
	var body *Block
	missingBody := !p.is("{") && !p.is("=>")
	if missingBody {
		body = &Block{Base: p.location(BlockStatement, p.position()), Body: []Node{}}
		p.take(";")
	} else {
		body = p.callableBody()
	}
	return &Function{
		Base: p.location(FunctionStatement, start), DeclarationKind: declaration, Name: name, Parameters: parameters,
		Body: body, Declared: declared, Async: async, Sync: synchronous, Generator: generator, MissingBody: missingBody,
		ReceiverType: receiver, ReceiverTypeArguments: arguments, Operator: operator, TypeParameters: typeParameters,
		ReturnType: returnType, Comments: comments,
	}
}

func (p *parser) parameters() []*Parameter {
	p.expect("(")
	parameters := make([]*Parameter, 0)
	for !p.take(")") {
		parameterStart := p.position()
		decorators := p.annotationApplications()
		modifiers := p.modifiers()
		rest := p.take("...")
		parameterName := p.binding()
		optional := p.take("?")
		declaredType := p.annotation()
		var defaultValue Node
		if p.take("=") {
			defaultValue = p.expression(1)
		}
		name, identifier := parameterName.(*Identifier)
		receiver := identifier && name.Name == "this"
		if receiver {
			if modifiers.access != "" || modifiers.readonly {
				p.fail("A this parameter cannot be a parameter property")
			}
			if len(parameters) != 0 || rest || optional || defaultValue != nil {
				p.fail("A this parameter must be the first non-rest parameter without optional/default syntax")
			}
		}
		base := p.location(FunctionParameter, parameterStart)
		if len(decorators) != 0 {
			base.AnnotationMetadata = &AnnotationMetadata{Annotations: decorators}
		}
		parameters = append(parameters, &Parameter{
			Base: base, TypeAnnotation: declaredType, DefaultValue: defaultValue,
			Name: parameterName, AccessModifier: modifiers.access, Readonly: modifiers.readonly, Rest: rest, Optional: optional, ThisParameter: receiver,
		})
		if !p.take(",") {
			p.expect(")")
			break
		}
	}
	return parameters
}

func (p *parser) number(token lexer.Token) Node {
	text := strings.ReplaceAll(token.Value.String(), "_", "")
	kind := IntLiteral
	explicit := strings.HasSuffix(text, "i")
	if explicit {
		text = strings.TrimSuffix(text, "i")
	}
	if strings.HasSuffix(text, "n") || strings.HasSuffix(text, "N") || strings.HasSuffix(text, "L") {
		suffix := text[len(text)-1]
		raw := text[:len(text)-1]
		base := 10
		if len(raw) > 2 && raw[0] == '0' && strings.ContainsRune("xXoObB", rune(raw[1])) {
			base = 0
		}
		value, ok := new(big.Int).SetString(raw, base)
		if suffix == 'L' {
			kind = LongLiteral
		} else {
			kind = BigIntLiteral
		}
		if !ok {
			panic(&Error{Message: "Invalid bigint or long literal", Token: token})
		}
		return &Literal{Base: Base{Kind: kind, Range: token.Range}, Value: BigInt{value}}
	}
	var value float64
	var err error
	switch {
	case strings.HasPrefix(strings.ToLower(text), "0x"), strings.HasPrefix(strings.ToLower(text), "0b"), strings.HasPrefix(strings.ToLower(text), "0o"):
		var n uint64
		n, err = strconv.ParseUint(text, 0, 64)
		value = float64(n)
	default:
		if strings.ContainsAny(text, ".eE") {
			kind = FloatLiteral
		}
		value, err = strconv.ParseFloat(text, 64)
	}
	if err != nil || math.IsInf(value, 0) {
		panic(&Error{Message: "Invalid number literal", Token: token})
	}
	if explicit {
		value = float64(int32(int64(math.Mod(math.Trunc(value), 4294967296))))
		kind = IntLiteral
	}
	return &Literal{Base{Kind: kind, Range: token.Range}, value, explicit}
}

func (p *parser) callableBody() *Block {
	if !p.take("=>") {
		return p.block()
	}
	value := p.expression(1)
	ret := &Expression{p.location(ReturnStatement, value.Location().Start), value}
	body := &Block{p.location(BlockStatement, value.Location().Start), []Node{ret}}
	p.endStatement()
	return body
}
