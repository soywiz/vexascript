package syntax

import "github.com/soywiz/vexascript/internal/lexer"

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

type ArrayBinding struct {
	Base
	Elements []Node `json:"elements"`
}

type ObjectBinding struct {
	Base
	Elements []Node `json:"elements"`
}

type BindingItem struct {
	Base
	Name           Node        `json:"name"`
	PropertyName   Node        `json:"propertyName,omitempty"`
	TypeAnnotation *Identifier `json:"typeAnnotation,omitempty"`
	Shorthand      bool        `json:"shorthand,omitempty"`
	Computed       bool        `json:"computed,omitempty"`
	Rest           bool        `json:"rest,omitempty"`
	Initializer    Node        `json:"initializer,omitempty"`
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

func (p *parser) binding() Node {
	p.enter()
	defer func() { p.depth-- }()
	start := p.position()
	object := p.take("{")
	if !object && !p.take("[") {
		return p.identifier()
	}
	close := "]"
	if object {
		close = "}"
	}
	elements := make([]Node, 0)
	for !p.take(close) {
		elementStart := p.position()
		if !object && p.is(",") {
			elements = append(elements, p.location(BindingHole, elementStart))
		} else {
			elements = append(elements, p.bindingItem(elementStart, object))
		}
		if !p.take(",") {
			p.expect(close)
			break
		}
	}
	if object {
		return &ObjectBinding{p.location(ObjectBindingPattern, start), elements}
	}
	return &ArrayBinding{p.location(ArrayBindingPattern, start), elements}
}

func (p *parser) bindingItem(start lexer.Position, object bool) *BindingItem {
	rest := p.take("...")
	var name, property Node
	shorthand, computed := false, false
	if object && !rest {
		property, computed = p.objectKey()
		if p.take(":") {
			name = p.binding()
		} else {
			if _, ok := property.(*Identifier); !ok || computed {
				p.fail("Expected binding alias")
			}
			name, property, shorthand = property, nil, true
		}
	} else {
		name = p.binding()
	}
	var annotation *Identifier
	if !p.typeScript && !rest {
		if !object {
			annotation = p.annotation()
		} else if p.take("::") {
			annotation = p.typeAnnotation()
		}
	}
	var initializer Node
	if p.take("=") {
		initializer = p.expression(1)
	}
	return &BindingItem{Base: p.location(BindingElement, start), Name: name, PropertyName: property, TypeAnnotation: annotation,
		Shorthand: shorthand, Computed: computed, Rest: rest, Initializer: initializer}
}

func BindingIdentifiers(node Node) []*Identifier {
	var names []*Identifier
	var walk func(Node)
	walk = func(value Node) {
		switch n := value.(type) {
		case *Identifier:
			names = append(names, n)
		case *ArrayBinding:
			for _, element := range n.Elements {
				walk(element)
			}
		case *ObjectBinding:
			for _, element := range n.Elements {
				walk(element)
			}
		case *BindingItem:
			walk(n.Name)
		}
	}
	walk(node)
	return names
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
		if !p.take(",") {
			p.expect("]")
			break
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
