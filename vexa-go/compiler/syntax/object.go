package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type Object struct {
	Base
	Properties    []Node `json:"properties"`
	TrailingComma bool   `json:"trailingComma,omitempty"`
}

type ObjectEntry struct {
	Base
	Key       Node   `json:"key"`
	Value     Node   `json:"value"`
	Shorthand bool   `json:"shorthand,omitempty"`
	Computed  bool   `json:"computed,omitempty"`
	Method    bool   `json:"method,omitempty"`
	Accessor  string `json:"accessorKind,omitempty"`
}

type FunctionValue struct {
	Base
	Parameters     []*Parameter     `json:"parameters"`
	Async          bool             `json:"async,omitempty"`
	Sync           bool             `json:"sync,omitempty"`
	ReturnType     *Identifier      `json:"returnType,omitempty"`
	Body           *Block           `json:"body"`
	Generator      bool             `json:"generator,omitempty"`
	Name           *Identifier      `json:"name,omitempty"`
	TypeParameters []*TypeParameter `json:"typeParameters,omitempty"`
}

type ObjectSpread struct {
	Base
	Argument Node `json:"argument"`
}

func (p *parser) object(start lexer.Position) *Object {
	properties := make([]Node, 0)
	trailingComma := false
	for !p.take("}") {
		properties = append(properties, p.objectProperty())
		if !p.take(",") {
			p.expect("}")
			break
		}
		trailingComma = p.is("}")
	}
	return &Object{Base: p.location(ObjectLiteral, start), Properties: properties, TrailingComma: trailingComma}
}

func (p *parser) objectKey() (Node, bool) {
	if p.take("[") {
		key := p.expression(1)
		p.expect("]")
		return key, true
	}
	if p.tokens.KindAt(p.index) == lexer.String || p.tokens.KindAt(p.index) == lexer.Number {
		return p.primary(), false
	}
	return p.identifier(), false
}

func (p *parser) objectProperty() Node {
	propertyStart := p.position()
	if p.take("...") {
		argument := p.expression(1)
		return &ObjectSpread{p.location(ObjectSpreadProperty, propertyStart), argument}
	}
	modifier := p.objectMethodModifier()
	if modifier != "" {
		p.advance()
	}
	key, computed := p.objectKey()
	var typeParameters []*TypeParameter
	if p.take("<") {
		typeParameters = p.typeParameters()
	}
	if p.is("(") || modifier != "" || typeParameters != nil {
		parameters := p.parameters()
		returnType := p.returnAnnotation()
		body := p.block()
		var name *Identifier
		if !computed {
			name, _ = key.(*Identifier)
		}
		function := &FunctionValue{
			Base: p.location(FunctionExpression, propertyStart), Parameters: parameters, ReturnType: returnType,
			Body: body, Name: name, TypeParameters: typeParameters, Async: modifier == "async", Sync: modifier == "sync",
		}
		entry := &ObjectEntry{Base: p.location(ObjectProperty, propertyStart), Key: key, Value: function, Computed: computed, Method: true}
		if modifier == "get" || modifier == "set" {
			entry.Accessor = modifier
		}
		return entry
	}
	value := key
	shorthand := false
	if p.take(":") {
		value = p.expression(1)
	} else if _, ok := key.(*Identifier); ok && !computed {
		shorthand = true
		if p.inAssignmentPattern && p.take("=") {
			initializer := p.expression(1)
			value = &Binary{p.location(AssignmentExpression, propertyStart), "=", key, initializer}
		}
	} else {
		p.fail("Expected ':'")
	}
	return &ObjectEntry{Base: p.location(ObjectProperty, propertyStart), Key: key, Value: value, Shorthand: shorthand, Computed: computed}
}

func (p *parser) objectMethodModifier() string {
	if p.is("async") || p.is("sync") || p.is("get") || p.is("set") {
		next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
		if next.Kind == lexer.Identifier || next.Kind == lexer.String || next.Kind == lexer.Number || next.Value.String() == "[" {
			return p.value()
		}
	}
	return ""
}

func (p *parser) functionExpression() *FunctionValue {
	start := p.position()
	async := p.take("async")
	synchronous := p.take("sync")
	p.expect("function")
	generator := p.take("*")
	var name *Identifier
	if !p.is("(") && !p.is("<") {
		name = p.identifier()
	}
	var typeParameters []*TypeParameter
	if p.take("<") {
		typeParameters = p.typeParameters()
	}
	parameters := p.parameters()
	returnType := p.returnAnnotation()
	body := p.block()
	return &FunctionValue{
		Base: p.location(FunctionExpression, start), Name: name, Parameters: parameters, Body: body,
		ReturnType: returnType, Async: async, Sync: synchronous, Generator: generator, TypeParameters: typeParameters,
	}
}
