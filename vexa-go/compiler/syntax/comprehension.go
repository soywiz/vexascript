package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type Comprehension struct {
	Base
	Iterator      Node   `json:"iterator"`
	Iterable      Node   `json:"iterable"`
	Body          Node   `json:"body"`
	IterationKind string `json:"iterationKind"`
}

type Spread struct {
	Base
	Argument             Node `json:"argument"`
	ComprehensionElement bool `json:"comprehensionElement,omitempty"`
}

type Comma struct {
	Base
	Expressions []Node `json:"expressions"`
}

type LoopVariable struct {
	Base
	DeclarationKind string `json:"declarationKind"`
	Name            Node   `json:"name"`
}

func (p *parser) iterator() Node {
	start := p.position()
	kind := p.declarationKind()
	if kind == "" {
		return p.identifier()
	}
	name := p.binding()
	return &LoopVariable{p.location(VariableStatement, start), kind, name}
}

func (p *parser) array(start lexer.Position) Node {
	elements := make([]Node, 0)
	for !p.take("]") {
		itemStart := p.position()
		switch {
		case p.is(","):
			elements = append(elements, p.location(ArrayHole, itemStart))
		case p.is("for"):
			comprehension := p.comprehension(itemStart)
			if len(elements) == 0 && p.take("]") {
				comprehension.Base.Range.Start = start
				return comprehension
			}
			elements = append(elements, &Spread{p.location(SpreadExpression, itemStart), comprehension, true})
		default:
			elements = append(elements, p.listElement())
		}
		if !p.take(",") && !p.is("]") {
			p.fail("Expected ',' or ']' in array literal")
		}
	}
	return &Array{p.location(ArrayLiteral, start), elements}
}

func (p *parser) comprehension(start lexer.Position) *Comprehension {
	p.expect("for")
	p.expect("(")
	iterator := p.iterator()
	kind := p.value()
	if !p.take("of") && !p.take("in") {
		p.fail("Expected 'in' or 'of'")
	}
	iterable := p.expression(1)
	p.expect(")")
	body := p.expression(1)
	return &Comprehension{p.location(ArrayComprehension, start), iterator, iterable, body, kind}
}

func (p *parser) listElement() Node {
	start := p.position()
	if p.take("...") {
		expression := p.expression(1)
		return &Spread{p.location(SpreadExpression, start), expression, false}
	}
	return p.expression(1)
}

func (p *parser) ifExpression(start lexer.Position) *If {
	p.expect("(")
	condition := p.expression(1)
	p.expect(")")
	thenBranch := p.ifValueBranch()
	var elseBranch Node
	if p.take("else") {
		elseBranch = p.ifValueBranch()
	}
	return &If{p.location(IfStatement, start), condition, thenBranch, elseBranch}
}

func (p *parser) ifValueBranch() Node {
	start := p.position()
	if p.is("{") {
		return p.block()
	}
	value := p.expression(1)
	switch value.(type) {
	case *Expression, *BranchStatement, *If:
		return value
	}
	return &Expression{p.location(ExpressionStatement, start), value}
}
