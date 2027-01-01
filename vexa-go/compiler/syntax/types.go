package syntax

import (
	"iter"
	"strings"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

func (p *parser) annotation() *Identifier {
	if !p.take(":") {
		return nil
	}
	return p.typeAnnotation()
}

func (p *parser) returnAnnotation() *Identifier {
	if !p.take(":") {
		return nil
	}
	start := p.position()
	text := p.returnTypeText()
	return &Identifier{p.location(IdentifierKind, start), text}
}

func (p *parser) returnTypeText() string {
	return p.returnTypeTextWithNullableSuffix(true)
}

func (p *parser) returnTypeTextWithNullableSuffix(nullable bool) string {
	assertion := p.take("asserts")
	text := p.typeTextWithOptions(true, nullable)
	if p.take("is") {
		text += " is " + p.typeTextWithOptions(true, nullable)
	}
	if assertion {
		text = "asserts " + text
	}
	return text
}

func (p *parser) typeAnnotation() *Identifier {
	start := p.position()
	text := p.typeText()
	return &Identifier{p.location(IdentifierKind, start), text}
}

func (p *parser) typeText() string {
	return p.typeTextWithConditional(true)
}

func (p *parser) typeTextWithConditional(conditional bool) string {
	return p.typeTextWithOptions(conditional, conditional)
}

func (p *parser) typeTextWithOptions(conditional, nullable bool) string {
	p.enter()
	defer func() { p.depth-- }()

	for p.take("|") {
	}
	if p.declarationFile {
		p.take("&")
	}
	var text string
	switch {
	case p.take("readonly"):
		return "readonly " + p.typeTextWithOptions(conditional, nullable)
	case p.take("unique"):
		return "unique " + p.typeTextWithOptions(conditional, nullable)
	case p.take("keyof"):
		return "keyof " + p.typeTextWithOptions(conditional, nullable)
	case p.is("infer") && p.tokens.At(min(p.index+1, p.tokens.Len()-1)).Kind == lexer.Identifier:
		p.advance()
		text = "infer " + p.identifier().Name
		if p.take("extends") {
			text += " extends " + p.typeTextWithConditional(false)
		}
	case p.take("{"):
		text = p.objectType()
	case p.is("typeof"), p.is("import") && p.tokenAfterIs("("):
		query := p.take("typeof")
		if query {
			text = "typeof "
		}
		text += p.typeQueryOperand()
		if (!query || p.declarationFile) && p.position().Line == p.previousEnd().Line && p.take("<") {
			text += "<" + strings.Join(p.typeArguments(), ", ") + ">"
		}
	case p.take("["):
		entries := make([]string, 0)
		for !p.take("]") {
			entry := ""
			if p.take("...") {
				entry = "..."
			}
			entry += p.typeText()
			if p.take("?") {
				entry += "?"
			}
			if p.take(":") {
				entry += ": " + p.typeText()
			}
			entries = append(entries, entry)
			if !p.take(",") {
				p.expect("]")
				break
			}
		}
		text = "[" + strings.Join(entries, ", ") + "]"
	case p.peek().Template != nil && len(p.peek().Template.ArgumentOffsets) > 0:
		text = p.templateType(p.peek().Template)
	case p.is("-") && p.tokens.At(min(p.index+1, p.tokens.Len()-1)).Kind == lexer.Number:
		p.advance()
		text = "-" + p.advance().Value.String()
	case p.tokens.KindAt(p.index) == lexer.String || p.tokens.KindAt(p.index) == lexer.Number:
		token := p.advance()
		text = token.Value.String()
		if token.Kind == lexer.String {
			escaped, _ := token.Value.MarshalJSON()
			text = string(escaped)
		}
	case p.is("new") && (p.tokenAfterIs("(") || p.tokenAfterIs("<")), p.is("abstract") && p.tokenAfterIs("new"):
		return p.constructType(nullable)
	case p.take("<"):
		start := p.index - 1
		p.typeParameters()
		typeParameters := p.compactTypeTextFrom(start)
		return typeParameters + p.functionTypeParameters() + " => " + p.returnTypeTextWithNullableSuffix(nullable)
	case p.take("("):
		after := p.afterParentheses(p.index - 1)
		if after >= 0 {
			arrow := p.tokens.At(after)
			if arrow.Kind == lexer.Symbol && (arrow.Value.String() == "=>" || arrow.Value.String() == "->") {
				parameters := compactTypeText(p.tokens.All(p.index, after-1))
				p.index = after + 1
				return "(" + parameters + ") => " + p.returnTypeTextWithNullableSuffix(nullable)
			}
		}
		text = "(" + p.typeText() + ")"
		p.expect(")")
	default:
		text = p.identifier().Name
		for p.take(".") {
			if p.is("(") {
				text += "." + p.typeText()
				break
			}
			text += "." + p.identifier().Name
		}
		if p.position().Line == p.previousEnd().Line && p.take("<") {
			text += "<" + strings.Join(p.typeArguments(), ", ") + ">"
		}
	}
suffixes:
	for {
		switch {
		case p.is("[") && p.position().Line == p.previousEnd().Line:
			text += p.typeBracketSuffix()
		case nullable && !p.typeScript && p.take("?"):
			text += "?"
		default:
			break suffixes
		}
	}
	if p.is("|") || p.is("&") {
		text += " " + p.advance().Value.String() + " " + p.typeTextWithOptions(conditional, nullable)
	}
	if conditional && p.take("extends") {
		constraint := p.typeTextWithConditional(false)
		p.expect("?")
		consequent := p.typeText()
		p.expect(":")
		return text + " extends " + constraint + " ? " + consequent + " : " + p.typeTextWithOptions(true, nullable)
	}
	return text
}

func (p *parser) typeBracketSuffix() string {
	p.expect("[")
	index := ""
	if !p.is("]") {
		index = p.typeText()
	}
	p.expect("]")
	return "[" + index + "]"
}

func (p *parser) templateType(template *lexer.Template) string {
	var text strings.Builder
	text.WriteByte('`')
	for i, offset := range template.ArgumentOffsets {
		p.moveToTemplateArgument(offset)
		p.expect("(")
		text.WriteString(template.Parts[i].String())
		text.WriteString("${")
		text.WriteString(p.typeText())
		p.expect(")")
		text.WriteByte('}')
	}
	for p.position().Offset < template.End.Offset {
		p.advance()
	}
	text.WriteString(template.Parts[len(template.Parts)-1].String())
	text.WriteByte('`')
	return text.String()
}

func (p *parser) constructType(nullable bool) string {
	prefix := ""
	if p.take("abstract") {
		prefix = "abstract "
	}
	p.expect("new")
	prefix += "new"
	if p.take("<") {
		start := p.index - 1
		p.typeParameters()
		prefix += p.compactTypeTextFrom(start)
	}
	return prefix + " " + p.functionTypeParameters() + " => " + p.typeTextWithOptions(true, nullable)
}

func (p *parser) functionTypeParameters() string {
	open := p.index
	p.expect("(")
	after := p.afterParentheses(open)
	if after < 0 {
		p.fail("Expected ')' to close function type annotation")
	}
	parameters := compactTypeText(p.tokens.All(p.index, after-1))
	p.index = after
	p.expect("=>")
	return "(" + parameters + ")"
}

func (p *parser) typeQueryOperand() string {
	var name string
	if p.is("import") && p.tokenAfterIs("(") {
		p.advance()
		p.expect("(")
		module := p.moduleSpecifier()
		quoted, _ := module.Value.(lexer.Text).MarshalJSON()
		p.expect(")")
		name = "import(" + string(quoted) + ")"
	} else {
		name = p.identifier().Name
	}
	for p.take(".") {
		name += "." + p.identifier().Name
	}
	return name
}

func compactTypeText(tokens iter.Seq[lexer.Token]) string {
	const preceding = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_$0123456789>])"
	var text strings.Builder
	var last byte
	for token := range tokens {
		value := token.Value.String()
		if token.Kind == lexer.String {
			quoted, _ := token.Value.MarshalJSON()
			value = string(quoted)
		}
		if value == "" {
			continue
		}
		if token.Kind == lexer.Identifier && (last >= utf8.RuneSelf || strings.ContainsRune(preceding, rune(last))) {
			text.WriteByte(' ')
		}
		text.WriteString(value)
		last = value[len(value)-1]
	}
	return text.String()
}

func (p *parser) compactTypeTextFrom(start int) string {
	return compactTypeText(p.tokens.All(start, p.index)) + strings.Repeat(">", p.typeClosePrefix)
}

func (p *parser) typeArguments() []string {
	var arguments []string
	for {
		arguments = append(arguments, p.typeText())
		if !p.take(",") {
			p.expectTypeClose()
			return arguments
		}
	}
}

// Type arguments can end inside an operator. Consume the leading '>' in the
// parser cursor so speculative parses can share the original token slice.
func (p *parser) expectTypeClose() {
	switch p.value() {
	case ">>", ">>>":
		p.typeClosePrefix++
		return
	case ">=", ">>=", ">>>=":
		if p.formatTypeAssignment {
			p.typeClosePrefix++
			return
		}
	}
	p.expect(">")
}

func (p *parser) objectType() string {
	var entries []string
	for !p.take("}") {
		entries = append(entries, p.objectTypeMember())
		if !p.take(";") && !p.take(",") && !p.is("}") &&
			p.position().Line <= p.previousEnd().Line {
			p.fail("Expected a separator in object type")
		}
	}
	if len(entries) == 0 {
		return "{}"
	}
	return "{ " + strings.Join(entries, ", ") + " }"
}

func (p *parser) objectTypeMember() string {
	var prefix string
	if p.is("+") || p.is("-") {
		prefix = p.advance().Value.String()
		p.expect("readonly")
		prefix += "readonly "
	} else if p.is("readonly") && !p.tokenAfterIs(":") && !p.tokenAfterIs("?") {
		p.advance()
		prefix = "readonly "
	}

	var name string
	computed := false
	nameStart := p.index
	anonymous := p.is("(") || p.is("<")
	if p.take("[") {
		parameter := p.typeText()
		if p.take("in") {
			name = parameter + " in " + p.typeText()
			if p.take("as") {
				name += " as " + p.typeText()
			}
		} else if p.take(":") {
			name = parameter + ": " + p.typeText()
		} else {
			computed = true
		}
		p.expect("]")
		name = "[" + name + "]"
	} else if p.tokens.KindAt(p.index) == lexer.String {
		quoted, _ := p.advance().Value.MarshalJSON()
		name = string(quoted)
	} else if p.tokens.KindAt(p.index) == lexer.Number {
		name = p.advance().Value.String()
	} else if !anonymous {
		name = p.identifier().Name
	}
	if p.is("+") || p.is("-") {
		name += p.advance().Value.String()
		p.expect("?")
		name += "?"
	} else if p.take("?") {
		name += "?"
	}
	if p.is("<") {
		start := p.index
		p.advance()
		p.typeParameters()
		name += p.compactTypeTextFrom(start)
	}
	if anonymous && !p.is("(") {
		p.fail("Expected '(' after call signature type parameters")
	}
	method := p.is("(")
	if method {
		after := p.afterParentheses(p.index)
		if after < 0 {
			p.fail("Expected ')' to close the method signature")
		}
		name += compactTypeText(p.tokens.All(p.index, after))
		p.index = after
		if anonymous {
			if p.take(":") {
				name += ": " + p.returnTypeText()
			}
			return name
		}
	}
	p.expect(":")
	var annotation string
	if method && p.declarationFile {
		annotation = p.returnTypeText()
	} else {
		annotation = p.typeText()
	}
	if computed {
		return strings.TrimSpace(prefix) + p.compactTypeTextFrom(nameStart)
	}
	return prefix + name + ": " + annotation
}

type TypeParameter struct {
	Base
	Name        *Identifier `json:"name"`
	Constraint  *Identifier `json:"constraint,omitempty"`
	DefaultType *Identifier `json:"defaultType,omitempty"`
	Const       bool        `json:"isConst,omitempty"`
}

func (p *parser) typeParameters() []*TypeParameter {
	var parameters []*TypeParameter
	for {
		start := p.position()
		isConst := false
		for (p.is("const") || p.is("in") || p.is("out")) &&
			p.tokens.KindAt(min(p.index+1, p.tokens.Len()-1)) == lexer.Identifier && !p.tokenAfterIs("extends") {
			isConst = isConst || p.is("const")
			p.advance()
		}
		name := p.identifier()
		var constraint, defaultType *Identifier
		if p.take("extends") {
			typeStart := p.position()
			typeName := p.typeText()
			constraint = &Identifier{p.location(IdentifierKind, typeStart), typeName}
		}
		if p.take("=") {
			typeStart := p.position()
			typeName := p.typeText()
			defaultType = &Identifier{p.location(IdentifierKind, typeStart), typeName}
		}
		parameters = append(parameters, &TypeParameter{p.location(TypeParameterKind, start), name, constraint, defaultType, isConst})
		if p.take(",") {
			if !p.is(">") && !p.is(">>") && !p.is(">>>") {
				continue
			}
		} else if !strings.HasPrefix(p.value(), ">") {
			p.fail("Expected ',' or '>' in type parameter list")
		}
		p.expectTypeClose()
		return parameters
	}
}

func (p *parser) typeIdentifiers() []*Identifier {
	var arguments []*Identifier
	for {
		start := p.position()
		text := p.typeText()
		arguments = append(arguments, &Identifier{p.location(IdentifierKind, start), text})
		if !p.take(",") {
			p.expectTypeClose()
			return arguments
		}
	}
}
