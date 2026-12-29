package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type PatternKind string

const (
	PatternLiteral    PatternKind = "literal"
	PatternType       PatternKind = "type"
	PatternExpression PatternKind = "expression"
	PatternBinding    PatternKind = "binding"
	PatternArray      PatternKind = "array"
	PatternHole       PatternKind = "hole"
	PatternObject     PatternKind = "object"
	PatternRest       PatternKind = "rest"
	PatternSpread     PatternKind = "spread"
	PatternCompare    PatternKind = "compare"
	PatternLogical    PatternKind = "logical"
	PatternWildcard   PatternKind = "wildcard"
)

type Pattern struct {
	Kind       PatternKind       `json:"patternKind"`
	Operand    Node              `json:"operand,omitempty"`
	Name       *Identifier       `json:"name,omitempty"`
	Type       *Identifier       `json:"type,omitempty"`
	Operator   string            `json:"operator,omitempty"`
	Elements   []*Pattern        `json:"elements,omitempty"`
	Properties []PatternProperty `json:"properties,omitempty"`
}

type PatternProperty struct {
	Key      string        `json:"key"`
	KeyNode  Node          `json:"-"`
	Pattern  *Pattern      `json:"pattern"`
	Computed bool          `json:"-"`
	Spread   *ObjectSpread `json:"-"`
}

type Match struct {
	Base
	Subject Node       `json:"subject,omitempty"`
	Arms    []MatchArm `json:"arms"`
}

type MatchArm struct {
	Condition      Node        `json:"condition,omitempty"`
	Pattern        *Pattern    `json:"pattern,omitempty"`
	Body           Node        `json:"body"`
	ConditionRange lexer.Range `json:"-"`
	DefaultKeyword string      `json:"-"`
	ExplicitWhen   bool        `json:"-"`
	Delimiter      string      `json:"-"`
}

type Is struct {
	Base
	Operator string   `json:"operator"`
	Left     Node     `json:"left"`
	Right    *Pattern `json:"right"`
}

func (p *parser) match(start lexer.Position) *Match {
	var subject Node
	if p.take("(") {
		subject = p.expression(1)
		p.expect(")")
	}
	p.expect("{")
	arms := make([]MatchArm, 0)
	for !p.take("}") {
		arm := MatchArm{}
		if p.is("else") || p.is("default") {
			arm.DefaultKeyword = p.advance().Value.String()
		} else {
			arm.ExplicitWhen = p.take("when")
			arm.ConditionRange.Start = p.position()
			if subject == nil {
				arm.Condition = p.expression(1)
			} else {
				arm.Pattern = p.pattern(1)
			}
			arm.ConditionRange.End = p.previousEnd()
		}
		arm.Delimiter = p.value()
		if !p.take("->") {
			p.expect(":")
		}
		p.armDepth++
		if p.is("{") {
			arm.Body = p.block()
		} else {
			arm.Body = p.expression(1)
		}
		p.armDepth--
		arms = append(arms, arm)
		if !p.take(",") {
			p.take(";")
		}
	}
	return &Match{p.location(MatchExpression, start), subject, arms}
}

// An arm starts on a new line with a top-level arrow or separator. This
// prevents a bracket or comparison in the next arm from extending the body.
func (p *parser) startsMatchArm() bool {
	if p.armDepth == 0 || p.index == 0 ||
		p.position().Line <= p.previousEnd().Line {
		return false
	}
	line, nesting := p.position().Line, 0
	for index := p.index; index < p.tokens.Len(); index++ {
		token := p.tokens.At(index)
		if token.Range.Start.Line != line {
			break
		}
		if token.Kind != lexer.Symbol {
			continue
		}
		switch token.Value.String() {
		case "(", "[", "{":
			nesting++
		case ")", "]", "}":
			nesting--
		case "->", ":":
			if nesting == 0 {
				return true
			}
		}
	}
	return false
}

func (p *parser) pattern(minimum int) *Pattern {
	p.enter()
	defer func() { p.depth-- }()

	left := p.patternPrimary()
	for p.is("and") || p.is("or") {
		operator := p.value()
		precedence := 1
		if operator == "and" {
			precedence = 2
		}
		if precedence < minimum {
			break
		}
		p.advance()
		right := p.pattern(precedence + 1)
		left = &Pattern{Kind: PatternLogical, Operator: operator, Elements: []*Pattern{left, right}}
	}
	return left
}

func (p *parser) patternPrimary() *Pattern {
	switch {
	case p.take("("):
		value := p.pattern(1)
		p.expect(")")
		return value
	case p.take("["):
		return p.arrayPattern()
	case p.take("{"):
		return p.objectPattern()
	case p.take("val") || p.take("let") || p.take("const") || p.take("var"):
		name := p.identifier()
		return &Pattern{Kind: PatternBinding, Name: name, Type: p.annotation()}
	case p.take("..."):
		start := p.tokens.StartAt(p.index - 1)
		if p.is(",") || p.is("]") {
			return &Pattern{Kind: PatternRest}
		}
		argument := p.expression(1)
		return &Pattern{Kind: PatternSpread, Operand: &Spread{Base: p.location(SpreadExpression, start), Argument: argument}}
	}
	switch p.value() {
	case "<", ">", "<=", ">=", "==", "!=", "===", "!==":
		operator := p.advance().Value.String()
		return &Pattern{Kind: PatternCompare, Operator: operator, Operand: p.expression(9)}
	}
	if p.tokens.KindAt(p.index) == lexer.Identifier && !p.is("true") && !p.is("false") && !p.is("null") && !p.is("undefined") {
		name := p.identifier()
		if p.is("(") || p.is(".") || p.is("[") && p.position().Line == name.Range.End.Line {
			return &Pattern{Kind: PatternExpression, Operand: p.postfix(name, name.Range.Start)}
		}
		return &Pattern{Kind: PatternType, Type: name}
	}
	return &Pattern{Kind: PatternLiteral, Operand: p.primary()}
}

func (p *parser) arrayPattern() *Pattern {
	var elements []*Pattern
	hasRest := false
	for !p.take("]") {
		if p.take(",") {
			elements = append(elements, &Pattern{Kind: PatternHole})
			continue
		}
		element := p.pattern(1)
		if element.Kind == PatternRest {
			if hasRest {
				p.fail("Only one rest pattern is allowed in an array pattern")
			}
			hasRest = true
		}
		elements = append(elements, element)
		if !p.take(",") {
			p.expect("]")
			break
		}
	}
	return &Pattern{Kind: PatternArray, Elements: elements}
}

func (p *parser) objectPattern() *Pattern {
	var fields []PatternProperty
	for !p.take("}") {
		start := p.position()
		if p.take("...") {
			argument := p.expression(1)
			fields = append(fields, PatternProperty{Spread: &ObjectSpread{Base: p.location(ObjectSpreadProperty, start), Argument: argument}})
			if p.take(",") {
				continue
			}
			p.expect("}")
			break
		}
		var key Node
		var name string
		computed := p.take("[")
		if computed {
			key = p.expression(1)
			p.expect("]")
		} else if p.tokens.KindAt(p.index) == lexer.String {
			name = p.value()
			key = p.primary()
		} else {
			identifier := p.identifier()
			name, key = identifier.Name, identifier
		}
		pattern := &Pattern{Kind: PatternWildcard}
		if p.take(":") {
			pattern = p.pattern(1)
		} else if computed {
			p.fail("Expected ':' after computed matcher key")
		}
		fields = append(fields, PatternProperty{Key: name, KeyNode: key, Pattern: pattern, Computed: computed})
		if !p.take(",") {
			p.expect("}")
			break
		}
	}
	return &Pattern{Kind: PatternObject, Properties: fields}
}

// PrimitiveMatcher returns the JavaScript typeof label for a primitive pattern.
func PrimitiveMatcher(name string) string {
	switch name {
	case "string", "boolean":
		return name
	case "int", "number":
		return "number"
	case "long", "bigint":
		return "bigint"
	default:
		return ""
	}
}
