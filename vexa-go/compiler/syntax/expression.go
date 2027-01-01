package syntax

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

// Precedence reports parser precedence, with assignment as the lowest
// supported binary precedence and power the highest.
func Precedence(operator string) int {
	switch operator {
	case "=", "+=", "-=", "%=", "*=", "**=", "/=", "&=", "|=", "^=", "&&=", "||=", "??=", "<<=", ">>=", ">>>=":
		return 1
	case "||", "??":
		return 2
	case "&&":
		return 3
	case "|":
		return 4
	case "^":
		return 5
	case "&":
		return 6
	case "==", "!=", "===", "!==":
		return 7
	case "<", ">", "<=", ">=", "<=>", "in", "instanceof", "is":
		return 8
	case "<<", ">>", ">>>":
		return 9
	case "...", "..<":
		return 10
	case "+", "-":
		return 11
	case "*", "/", "\\", "%":
		return 12
	case "**":
		return 13
	default:
		return 0
	}
}

func RightAssociative(operator string) bool { return operator == "**" || Precedence(operator) == 1 }

func (p *parser) expression(minimum int) Node {
	return p.parseExpression(minimum, false)
}

func (p *parser) parseExpression(minimum int, pipeBody bool) Node {
	p.enter()
	defer func() { p.depth-- }()

	start := p.position()
	var left Node
	if p.is("++") || p.is("--") {
		token := p.advance()
		operator := token.Value.String()
		child := p.expression(14)
		checkTopicWrite(child, token)
		left = &Update{p.location(UpdateExpression, start), operator, child, true}
	} else if p.is("!") || p.is("~") || p.is("-") || p.is("+") || p.is("typeof") || p.is("void") || p.is("delete") || p.is("await") || p.is("yield") || p.is("go") && p.isGoExpression() {
		operator := p.advance().Value.String()
		if operator == "yield" && p.take("*") {
			operator = "yield*"
		}
		operandPrecedence := 14
		if !p.typeScript && (operator == "yield" || operator == "yield*") {
			operandPrecedence = 1
		}
		child := p.expression(operandPrecedence)
		left = &Unary{p.location(UnaryExpression, start), operator, child}
	} else {
		left = p.postfix(p.primary(), start)
	}
	for !p.startsMatchArm() && (p.tokens.KindAt(p.index) == lexer.Symbol || p.tokens.KindAt(p.index) == lexer.Identifier) {
		operator := p.value()
		if !p.typeScript && minimum == 1 && operator == ".." && p.suppressChain == 0 {
			left = p.chain(left)
			operator = p.value()
			if operator != "|>" {
				return left
			}
		}
		if !p.typeScript && minimum == 1 && operator == "|>" {
			pipe := p.advance()
			body := p.parsePipelineBody(pipe)
			left = &Binary{p.location(BinaryExpression, start), operator, left, body}
			continue
		}
		if pipeBody && (operator == "?" || Precedence(operator) == 1 || operator == "=>") {
			p.fail("Parenthesize the pipeline body")
		}
		if minimum <= 2 && operator == "?" {
			p.advance()
			consequent := p.expression(1)
			p.expect(":")
			alternate := p.expression(1)
			left = &Conditional{p.location(ConditionalExpression, start), left, consequent, alternate}
			continue
		}
		if minimum <= 2 && (operator == "as" || operator == "satisfies") {
			p.advance()
			annotation := p.typeAnnotation()
			kind := AsExpression
			if operator == "satisfies" {
				kind = SatisfiesExpression
			}
			left = &Assertion{p.location(kind, start), left, annotation}
			continue
		}
		precedence := Precedence(operator)
		if precedence < minimum {
			break
		}
		if precedence == 1 {
			checkTopicWrite(left, p.peek())
		}
		p.advance()
		if operator == "is" {
			pattern := p.pattern(1)
			left = &Is{p.location(BinaryExpression, start), operator, left, pattern}
			continue
		}
		rightMin := precedence + 1
		if RightAssociative(operator) {
			rightMin = precedence
		}
		right := p.expression(rightMin)
		kind := BinaryExpression
		switch {
		case operator == "..." || operator == "..<":
			left = &Range{p.location(RangeExpression, start), left, right, operator == "..<"}
			continue
		case precedence == 1:
			kind = AssignmentExpression
		}
		left = &Binary{p.location(kind, start), operator, left, right}
	}
	return left
}

func checkTopicWrite(target Node, operator lexer.Token) {
	switch node := target.(type) {
	case *Identifier:
		if node.Name == "%" {
			panic(&Error{Message: "Cannot assign to pipeline topic '%'", Token: operator})
		}
	case *Array:
		for _, element := range node.Elements {
			checkTopicWrite(element, operator)
		}
	case *Object:
		for _, property := range node.Properties {
			checkTopicWrite(property, operator)
		}
	case *ObjectEntry:
		checkTopicWrite(node.Value, operator)
	case *ObjectSpread:
		checkTopicWrite(node.Argument, operator)
	case *Spread:
		checkTopicWrite(node.Argument, operator)
	}
}

func (p *parser) parsePipelineBody(pipe lexer.Token) Node {
	outer := p.pipeTopic
	used := false
	p.pipeTopic = &used
	defer func() { p.pipeTopic = outer }()
	start := p.peek()
	if p.is("yield") {
		p.fail("Parenthesize the pipeline body")
	}
	body := p.parseExpression(2, true)
	if _, arrow := body.(*Arrow); arrow && body.Location().Start.Offset == start.Range.Start.Offset {
		panic(&Error{Message: "Parenthesize the pipeline body", Token: start})
	}
	if !used {
		panic(&Error{Message: "Pipeline body must use topic '%'", Token: pipe})
	}
	return body
}

type Chain struct {
	Base
	Receiver   Node   `json:"receiver"`
	Operations []Node `json:"operations"`
}

func (p *parser) chain(receiver Node) *Chain {
	operations := make([]Node, 0)
	for p.take("..") {
		start := p.tokens.StartAt(p.index - 1)
		property := p.identifier()
		member := &Member{Base: p.location(MemberExpression, start), Object: receiver, Property: property}
		operation := p.postfix(member, start)
		if operator := p.value(); Precedence(operator) == 1 {
			p.advance()
			p.suppressChain++
			right := p.expression(1)
			p.suppressChain--
			operation = &Binary{p.location(AssignmentExpression, start), operator, operation, right}
		}
		operations = append(operations, operation)
	}
	return &Chain{p.location(ChainExpression, receiver.Location().Start), receiver, operations}
}

type Assertion struct {
	Base
	Expression     Node        `json:"expression"`
	TypeAnnotation *Identifier `json:"typeAnnotation"`
}

type NonNull struct {
	Base
	Expression Node `json:"expression"`
}

type Conditional struct {
	Base
	Test       Node `json:"test"`
	Consequent Node `json:"consequent"`
	Alternate  Node `json:"alternate"`
}

func (p *parser) postfix(left Node, start lexer.Position) Node {
	for !p.startsMatchArm() {
		optional := p.take("?.")
		var typeArguments []*Identifier
		if p.is("<") {
			typeArguments = p.typeArgumentsFollowedBy("(")
		}
		if template := p.peek().Template; !optional && template != nil {
			call := p.taggedTemplate(left, start, template)
			call.TypeArguments = typeArguments
			left = call
			continue
		}
		switch {
		case p.take("("):
			args := p.callArguments()
			left = &Call{Base: p.location(CallExpression, start), Callee: left, Args: args, TypeArguments: typeArguments, Optional: optional}
		case !optional && (p.tokens.KindAt(p.index) == lexer.String || p.tokens.KindAt(p.index) == lexer.Character) &&
			p.position().Line == left.Location().End.Line:
			argument := p.primary()
			left = &Call{Base: p.location(CallExpression, start), Callee: left, Args: []Node{argument}}
		case p.is("[") && (optional || p.position().Line == left.Location().End.Line):
			p.advance()
			property := p.sequenceExpression()
			p.expect("]")
			left = &Member{Base: p.location(MemberExpression, start), Object: left, Property: property, Computed: true, Optional: optional}
		case p.is("!") && p.position().Line == left.Location().End.Line:
			p.advance()
			left = &NonNull{p.location(NonNullExpression, start), left}
		case p.is("::") && p.position().Line == left.Location().End.Line:
			p.advance()
			property := p.identifier()
			left = &PropertyReference{p.location(PropertyReferenceExpression, start), left, property}
		case optional || p.take(".") || p.is("!."):
			nonNull := p.take("!.")
			if p.is("{") {
				if nonNull {
					left = &NonNull{p.location(NonNullExpression, start), left}
				}
				body := p.trailingLambda()
				left = &Call{Base: p.location(CallExpression, start), Callee: left, Args: []Node{body}, Optional: optional, ReceiverBlockShorthand: true}
				continue
			}
			property := p.memberIdentifier()
			left = &Member{Base: p.location(MemberExpression, start), Object: left, Property: property, Optional: optional, NonNullAsserted: nonNull}
		case (p.is("++") || p.is("--")) && p.position().Line == left.Location().End.Line:
			checkTopicWrite(left, p.peek())
			operator := p.advance().Value.String()
			return &Update{p.location(UpdateExpression, start), operator, left, false}
		case p.suppressTrailingLambda == 0 && p.startsTrailingLambda() && p.position().Line == left.Location().End.Line:
			if construct, ok := left.(*New); ok && !p.typeScript {
				construct.Args = append(construct.Args, p.trailingLambda())
				construct.Base = p.location(NewExpression, start)
				continue
			}
			call, ok := left.(*Call)
			if !ok {
				switch left.(type) {
				case *Identifier, *Member:
					call = &Call{Callee: left}
					left = call
				default:
					return left
				}
			}
			call.Args = append(call.Args, p.trailingLambda())
			call.Base = p.location(CallExpression, start)
		default:
			return left
		}
	}
	return left
}

func (p *parser) taggedTemplate(tag Node, start lexer.Position, template *lexer.Template) *Call {
	args := make([]Node, 0, len(template.ArgumentOffsets))
	for _, offset := range template.ArgumentOffsets {
		p.moveToTemplateArgument(offset)
		args = append(args, p.primary())
	}
	for p.position().Offset < template.End.Offset {
		p.advance()
	}
	return &Call{
		Base:   Base{Kind: CallExpression, Range: lexer.Range{Start: start, End: template.End}},
		Callee: tag, Args: args, TemplateParts: template.Parts,
	}
}

func (p *parser) moveToTemplateArgument(offset int) {
	for p.position().Offset < offset || p.position().Offset == offset && !p.is("(") {
		p.advance()
	}
	if p.position().Offset != offset || !p.is("(") {
		p.fail("Expected template interpolation")
	}
}

func (p *parser) typeArgumentsFollowedBy(next string) (arguments []*Identifier) {
	probe := *p
	probe.advance()
	defer func() {
		if failure := recover(); failure != nil {
			if _, parseError := failure.(*Error); !parseError {
				panic(failure)
			}
			arguments = nil
		}
	}()
	arguments = probe.typeIdentifiers()
	if !probe.is(next) && !(next == "(" && probe.peek().Template != nil) {
		return nil
	}
	p.index, p.typeClosePrefix = probe.index, probe.typeClosePrefix
	return arguments
}

func (p *parser) elements(close string, holes bool) []Node {
	elements := make([]Node, 0)
	for !p.take(close) {
		if holes && p.is(",") {
			elements = append(elements, p.location(ArrayHole, p.position()))
		} else {
			elements = append(elements, p.listElement())
		}
		if !p.take(",") {
			p.expect(close)
			break
		}
	}
	return elements
}

func (p *parser) sequenceExpression() Node {
	start := p.position()
	first := p.expression(1)
	if !p.take(",") {
		return first
	}
	indices := []Node{first, p.expression(1)}
	for p.take(",") {
		indices = append(indices, p.expression(1))
	}
	return &Comma{p.location(CommaExpression, start), indices}
}

func (p *parser) callArguments() []Node {
	args := make([]Node, 0)
	for !p.take(")") {
		if p.tokens.KindAt(p.index) == lexer.Identifier && p.tokenAfterIs(":") {
			start := p.position()
			name := p.identifier()
			p.expect(":")
			value := p.expression(1)
			args = append(args, &NamedArgument{p.location(NamedArgumentKind, start), name, value})
		} else {
			bareBrace := p.is("{")
			argument := p.listElement()
			if lambda, ok := argument.(*Arrow); bareBrace && ok && lambda.ContextualObjectLiteral != nil {
				start := lambda.Range.Start
				base := Base{Kind: IdentifierKind, Range: lexer.Range{Start: start, End: start}}
				lambda.Parameters = []*Parameter{{
					Base: Base{Kind: FunctionParameter, Range: base.Range}, Name: &Identifier{Base: base, Name: "it"},
				}}
				lambda.ImplicitParameter = true
			}
			args = append(args, argument)
		}
		if !p.take(",") {
			p.expect(")")
			break
		}
	}
	return args
}

// Identify the whole target before interpreting nested braces as lambdas.
func (p *parser) startsAssignmentPattern() bool {
	if !p.is("{") && !p.is("[") {
		return false
	}
	close := "}"
	if p.is("[") {
		close = "]"
	}
	end := p.afterGroup(p.index, p.value(), close)
	if end < 0 {
		return false
	}
	next := p.tokens.At(end)
	return next.Kind == lexer.Symbol && next.Value.String() == "="
}

func (p *parser) assignmentPattern() Node {
	p.inAssignmentPattern = true
	defer func() { p.inAssignmentPattern = false }()
	start := p.position()
	if p.take("{") {
		return p.object(start)
	}
	p.expect("[")
	return p.array(start)
}

func (p *parser) primary() Node {
	start := p.position()
	switch {
	case p.tokens.KindAt(p.index) == lexer.Topic:
		if p.pipeTopic == nil {
			p.fail("Pipeline topic '%' requires an enclosing pipeline")
		}
		*p.pipeTopic = true
		p.advance()
		return &Identifier{Base: p.location(IdentifierKind, start), Name: "%"}
	case p.is("@"):
		annotations := p.annotationApplications()
		return p.applyAnnotations(p.classLike(false, ClassExpression), annotations, start)
	case p.is("function") || (p.is("async") || p.is("sync")) && p.tokenAfterIs("function"):
		return p.functionExpression()
	case !p.typeScript && (p.is("async") || p.is("sync")) && p.tokenAfterIs("{"):
		return p.trailingLambda()
	case (p.is("async") || p.is("sync")) && p.hasAsyncArrow(), (p.is("(") || p.is("<")) && p.hasArrowParameters():
		modifier := ""
		if p.is("async") || p.is("sync") {
			modifier = p.advance().Value.String()
		}
		var typeParameters []*TypeParameter
		if p.take("<") {
			typeParameters = p.typeParameters()
		}
		var parameters []*Parameter
		var returnType *Identifier
		if p.is("(") {
			parameters = p.parameters()
			returnType = p.returnAnnotation()
		} else {
			name := p.identifier()
			parameters = []*Parameter{{Base: p.location(FunctionParameter, name.Range.Start), Name: name}}
		}
		p.expect("=>")
		arrow := p.arrow(start, parameters, returnType, modifier == "async", modifier == "sync")
		arrow.TypeParameters = typeParameters
		return arrow
	case p.take("("):
		if p.take(")") {
			return p.location(MissingExpression, start)
		}
		value := p.expression(1)
		if p.take(",") {
			expressions := []Node{value}
			for {
				expressions = append(expressions, p.expression(1))
				if !p.take(",") {
					break
				}
			}
			value = &Comma{p.location(CommaExpression, start), expressions}
		}
		p.expect(")")
		switch target := value.(type) {
		case *Member:
			end := p.previousEnd()
			target.GroupEnd = &end
		case *Call:
			end := p.previousEnd()
			target.GroupEnd = &end
		}
		return value
	case !p.inAssignmentPattern && p.startsAssignmentPattern():
		return p.assignmentPattern()
	case p.take("{"):
		if p.inAssignmentPattern {
			return p.object(start)
		}
		return p.braceExpression(start)
	case p.take("new"):
		return p.newExpression(start)
	case p.take("["):
		return p.array(start)
	case p.take("if"):
		return p.ifExpression(start)
	case !p.typeScript && p.take("return"):
		return p.returnExpression(start)
	case !p.typeScript && p.take("throw"):
		value := p.expression(1)
		return &Expression{p.location(ThrowStatement, start), value}
	case !p.typeScript && p.take("break"):
		return p.branchExpression(BreakStatement, start)
	case !p.typeScript && p.take("continue"):
		return p.branchExpression(ContinueStatement, start)
	case p.jsxEnabled && p.take("<"):
		return p.jsx(start)
	case !p.typeScript && p.is("match") && p.startsMatchBody():
		p.advance()
		return p.match(start)
	case p.is("import") && p.startsImportExpression():
		p.importExpression = true
		return p.identifier()
	}
	token := p.peek()
	base := Base{Range: token.Range}
	switch token.Kind {
	case lexer.Identifier:
		switch token.Value.String() {
		case "true", "false":
			p.advance()
			base.Kind = BooleanLiteral
			return &Literal{Base: base, Value: token.Value.String() == "true"}
		case "null":
			p.advance()
			base.Kind = NullLiteral
			return base
		case "undefined":
			p.advance()
			base.Kind = UndefinedLiteral
			return base
		case "class":
			return p.classLike(false, ClassExpression)
		case "interface", "import", "enum", "switch", "new", "yield", "await":
			p.fail("Unsupported syntax '" + token.Value.String() + "'")
		}
		id := p.identifier()
		if id.Name == "this" && p.take("@") {
			name := p.identifier()
			return &ReceiverLabel{p.location(IdentifierKind, start), "this", name.Name}
		}
		if p.take("=>") {
			return p.arrow(start, []*Parameter{{Base: p.location(FunctionParameter, start), Name: id}}, nil, false, false)
		}
		return id
	case lexer.Number:
		p.advance()
		return p.number(token)
	case lexer.RegExp:
		p.advance()
		base.Kind = RegExpLiteral
		value := token.Value.String()
		slash := strings.LastIndex(value, "/")
		return &RegExp{base, value[1:slash], value[slash+1:]}
	case lexer.Character:
		text := []rune(token.Value.String())
		if len(text) != 1 {
			if !p.editorRecovery {
				p.fail(CharacterLiteralLengthError)
			}
			p.recovered = append(p.recovered, &Error{CharacterLiteralLengthError, token})
			p.advance()
			base.Kind = StringLiteral
			return &Literal{Base: base, Value: slices.Clone(token.Value)}
		}
		p.advance()
		value := int(text[0])
		if len(token.Value) == 1 {
			value = int(token.Value[0])
		}
		base.Kind = CharacterLiteral
		return &Literal{Base: base, Value: value}
	case lexer.String:
		p.advance()
		base.Kind = StringLiteral
		return &Literal{Base: base, Value: slices.Clone(token.Value)}
	default:
		p.fail("Expected a number literal, string literal, identifier, '(', '[' or '{'")
		return nil
	}
}

func (p *parser) hasArrowParameters() (matches bool) {
	probe := *p
	defer func() {
		if failure := recover(); failure != nil {
			if _, parseError := failure.(*Error); !parseError {
				panic(failure)
			}
			matches = false
		}
	}()
	if probe.take("<") {
		probe.typeParameters()
		if !probe.is("(") {
			return false
		}
	}
	next := probe.afterParentheses(probe.index)
	if next < 0 {
		return false
	}
	probe.index = next
	if probe.is(":") {
		probe.returnAnnotation()
	}
	return probe.is("=>")
}

func (p *parser) startsMatchBody() bool {
	if !p.tokenAfterIs("(") {
		return p.tokenAfterIs("{")
	}
	next := p.afterParentheses(p.index + 1)
	return next >= 0 && p.tokens.KindAt(next) == lexer.Symbol && p.tokens.At(next).Value.String() == "{"
}

func (p *parser) afterParentheses(start int) int {
	return p.afterGroup(start, "(", ")")
}

func (p *parser) afterGroup(start int, open, close string) int {
	depth := 0
	for i := start; i < p.tokens.Len()-1; i++ {
		token := p.tokens.At(i)
		if token.Kind != lexer.Symbol {
			continue
		}
		switch token.Value.String() {
		case open:
			depth++
		case close:
			depth--
			if depth == 0 {
				return i + 1
			}
		}
	}
	return -1
}

func (p *parser) hasAsyncArrow() bool {
	probe := *p
	keyword := probe.advance()
	if probe.position().Line != keyword.Range.End.Line {
		return false
	}
	if probe.is("(") || probe.is("<") {
		return probe.hasArrowParameters()
	}
	if probe.peek().Kind != lexer.Identifier {
		return false
	}
	probe.advance()
	return probe.is("=>")
}

func (p *parser) isGoExpression() bool {
	next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
	return next.Kind == lexer.Identifier && next.Range.Start.Line == p.peek().Range.End.Line &&
		!slices.Contains([]string{"in", "instanceof", "is", "as"}, next.Value.String())
}

func (p *parser) arrow(start lexer.Position, parameters []*Parameter, returnType *Identifier, async, synchronous bool) *Arrow {
	var body Node
	if p.is("{") {
		body = p.block()
	} else {
		body = p.expression(1)
	}
	return &Arrow{Base: p.location(ArrowFunctionExpression, start), Parameters: parameters,
		Async: async, Sync: synchronous, Body: body, ReturnType: returnType}
}
