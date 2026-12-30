package syntax

type ReceiverLabel struct {
	Base
	Name  string `json:"name"`
	Label string `json:"receiverLabel"`
}

func (p *parser) receiverTypeSuffix(name *Identifier) (*Identifier, []*Identifier) {
	if p.typeScript || !p.is("[") || p.position().Line != name.Range.End.Line {
		return name, nil
	}
	start := p.index
	var suffix string
	array := true
	for p.is("[") {
		brackets := p.typeBracketSuffix()
		array = array && brackets == "[]"
		suffix += brackets
	}
	if !p.is(".") {
		p.index = start
		return name, nil
	}
	base := p.location(IdentifierKind, name.Range.Start)
	if array {
		return &Identifier{base, "Array"}, []*Identifier{{base, name.Name + suffix[2:]}}
	}
	return &Identifier{base, name.Name + suffix}, nil
}
