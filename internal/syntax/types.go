package syntax

import "strings"

func (p *parser) annotation() *Identifier {
	if !p.take(":") {
		return nil
	}
	start := p.position()
	text := p.typeText()
	return &Identifier{p.location(IdentifierKind, start), text}
}

func (p *parser) typeText() string {
	p.enter()
	defer func() { p.depth-- }()

	var text string
	switch {
	case p.take("{"):
		text = p.objectType()
	case p.take("("):
		var parameters []string
		for !p.take(")") {
			parameter := p.typeText()
			if p.take(":") {
				parameter += ": " + p.typeText()
			}
			parameters = append(parameters, parameter)
			if !p.take(",") {
				p.expect(")")
				break
			}
		}
		text = "(" + strings.Join(parameters, ", ") + ")"
		if p.take("=>") {
			text += " => " + p.typeText()
		}
	default:
		text = p.identifier().Name
		for p.take(".") {
			text += "." + p.identifier().Name
		}
		if p.take("<") {
			text += "<" + strings.Join(p.typeArguments(), ", ") + ">"
		}
	}
	for p.is("[") {
		if p.tokens[min(p.index+1, len(p.tokens)-1)].Value.String() != "]" {
			break
		}
		p.expect("[")
		p.expect("]")
		text += "[]"
	}
	if p.is("|") || p.is("&") {
		text += " " + p.advance().Value.String() + " " + p.typeText()
	}
	return text
}

func (p *parser) typeArguments() []string {
	var arguments []string
	for {
		arguments = append(arguments, p.typeText())
		if !p.take(",") {
			p.expect(">")
			return arguments
		}
	}
}

func (p *parser) objectType() string {
	var entries []string
	for !p.take("}") {
		name := p.identifier().Name
		if p.take("?") {
			name += "?"
		}
		p.expect(":")
		entries = append(entries, name+": "+p.typeText())
		if !p.take(";") && !p.take(",") {
			p.expect("}")
			break
		}
	}
	if len(entries) == 0 {
		return "{}"
	}
	return "{ " + strings.Join(entries, "; ") + " }"
}
