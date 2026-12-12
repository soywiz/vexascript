package syntax

import "github.com/soywiz/vexascript/internal/lexer"

type Object struct {
	Base
	Properties []Node `json:"properties"`
}

type ObjectEntry struct {
	Base
	Key       Node `json:"key"`
	Value     Node `json:"value"`
	Shorthand bool `json:"shorthand,omitempty"`
	Computed  bool `json:"computed,omitempty"`
	Method    bool `json:"method,omitempty"`
}

type FunctionValue struct {
	Base
	Parameters []*Parameter `json:"parameters"`
	ReturnType *Identifier  `json:"returnType,omitempty"`
	Body       *Block       `json:"body"`
	Name       Node         `json:"name,omitempty"`
}

type ObjectSpread struct {
	Base
	Argument Node `json:"argument"`
}

func (p *parser) object(start lexer.Position) *Object {
	properties := make([]Node, 0)
	for !p.take("}") {
		properties = append(properties, p.objectProperty())
		if !p.take(",") {
			p.expect("}")
			break
		}
	}
	return &Object{p.location(ObjectLiteral, start), properties}
}

func (p *parser) objectProperty() Node {
	propertyStart := p.position()
	if p.take("...") {
		argument := p.expression(1)
		return &ObjectSpread{p.location(ObjectSpreadProperty, propertyStart), argument}
	}
	computed := p.take("[")
	var key Node
	if computed {
		key = p.expression(1)
		p.expect("]")
	} else if p.peek().Kind == lexer.String || p.peek().Kind == lexer.Number {
		key = p.primary()
	} else {
		key = p.identifier()
	}
	if p.is("(") {
		parameters := p.parameters()
		returnType := p.returnAnnotation()
		body := p.block()
		function := &FunctionValue{p.location(FunctionExpression, propertyStart), parameters, returnType, body, key}
		return &ObjectEntry{p.location(ObjectProperty, propertyStart), key, function, false, computed, true}
	}
	value := key
	shorthand := false
	if p.take(":") {
		value = p.expression(1)
	} else if _, ok := key.(*Identifier); ok && !computed {
		shorthand = true
	} else {
		p.fail("Expected ':'")
	}
	return &ObjectEntry{p.location(ObjectProperty, propertyStart), key, value, shorthand, computed, false}
}
