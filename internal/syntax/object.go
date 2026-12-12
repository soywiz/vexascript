package syntax

import "github.com/soywiz/vexascript/internal/lexer"

type Object struct {
	Base
	Properties []*ObjectEntry `json:"properties"`
}

type ObjectEntry struct {
	Base
	Key       Node `json:"key"`
	Value     Node `json:"value"`
	Shorthand bool `json:"shorthand,omitempty"`
	Computed  bool `json:"computed,omitempty"`
}

func (p *parser) object(start lexer.Position) *Object {
	properties := make([]*ObjectEntry, 0)
	for !p.take("}") {
		propertyStart := p.position()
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
		value := key
		shorthand := false
		if p.take(":") {
			value = p.expression(1)
		} else if _, ok := key.(*Identifier); ok && !computed {
			shorthand = true
		} else {
			p.fail("Expected ':'")
		}
		properties = append(properties, &ObjectEntry{p.location(ObjectProperty, propertyStart), key, value, shorthand, computed})
		if !p.take(",") {
			p.expect("}")
			break
		}
	}
	return &Object{p.location(ObjectLiteral, start), properties}
}
