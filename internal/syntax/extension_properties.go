package syntax

func (p *parser) extensionPropertyAccessors(name, annotation *Identifier) []*Method {
	p.expect("{")
	var accessors []*Method
	for !p.take("}") {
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
			parameter := p.extensionSetterParameter(annotation)
			body := p.block()
			accessors = append(accessors, &Method{Base: p.location(ClassMethodMember, keyword.Range.Start),
				Name: name, Parameters: []*Parameter{parameter}, Body: body, Accessor: "set"})
		default:
			p.fail("Expected 'get' or 'set' inside extension property accessor block")
		}
		p.endStatement()
	}
	return accessors
}

func (p *parser) extensionSetterParameter(annotation *Identifier) *Parameter {
	if p.take("(") {
		name := p.identifier()
		if explicit := p.annotation(); explicit != nil {
			annotation = explicit
		}
		p.expect(")")
		return &Parameter{Base: p.location(FunctionParameter, name.Range.Start), Name: name, TypeAnnotation: annotation}
	}
	keyword := p.tokens[p.index-1]
	name := &Identifier{Base: Base{Kind: IdentifierKind, Range: keyword.Range}, Name: "newValue"}
	return &Parameter{Base: Base{Kind: FunctionParameter, Range: keyword.Range}, Name: name, TypeAnnotation: annotation}
}
