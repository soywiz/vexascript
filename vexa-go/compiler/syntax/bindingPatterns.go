package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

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
