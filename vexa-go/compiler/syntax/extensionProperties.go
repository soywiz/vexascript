package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

func (p *parser) propertyAccessors(name, annotation *Identifier, context string) []*Method {
	p.expect("{")
	var accessors []*Method
	for !p.is("}") {
		if p.tokens.KindAt(p.index) == lexer.EndOfFile {
			p.fail("Expected '}' to close " + context)
		}
		if p.take(";") {
			continue
		}
		keyword := p.peek()
		switch keyword.Value.String() {
		case "get":
			p.advance()
			body := p.callableBody()
			accessors = append(accessors, &Method{Base: p.location(ClassMethodMember, keyword.Range.Start),
				Name: name, Parameters: []*Parameter{}, ReturnType: annotation, Body: body, Accessor: "get"})
		case "set":
			p.advance()
			parameter := p.setterParameter(annotation)
			body := p.block()
			accessors = append(accessors, &Method{Base: p.location(ClassMethodMember, keyword.Range.Start),
				Name: name, Parameters: []*Parameter{parameter}, Body: body, Accessor: "set"})
		default:
			p.fail("Expected 'get' or 'set' inside " + context)
		}
		p.endStatement()
	}
	if len(accessors) == 0 {
		p.fail("Accessor block must contain at least one 'get' or 'set'")
	}
	p.advance()
	return accessors
}

func (p *parser) setterParameter(annotation *Identifier) *Parameter {
	if p.take("(") {
		name := p.identifier()
		if explicit := p.annotation(); explicit != nil {
			annotation = explicit
		}
		p.expect(")")
		return &Parameter{Base: p.location(FunctionParameter, name.Range.Start), Name: name, TypeAnnotation: annotation}
	}
	keyword := p.tokens.At(p.index - 1)
	name := &Identifier{Base: Base{Kind: IdentifierKind, Range: keyword.Range}, Name: "newValue"}
	return &Parameter{Base: Base{Kind: FunctionParameter, Range: keyword.Range}, Name: name, TypeAnnotation: annotation}
}
