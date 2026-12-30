package syntax

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type JSX struct {
	Base
	TagName     string `json:"tagName"`
	Attributes  []Node `json:"attributes"`
	Children    []Node `json:"children"`
	SelfClosing bool   `json:"selfClosing"`
	Reference   Node   `json:"reference,omitempty"`
}

type Fragment struct {
	Base
	Children []Node `json:"children"`
}

type JSXAttribute struct {
	Base
	Name  string `json:"name"`
	Value Node   `json:"value,omitempty"`
}

type JSXContainer struct {
	Base
	Expression Node `json:"expression"`
}

type JSXText struct {
	Base
	Value string `json:"value"`
}

func isJSXComponent(tag string) bool {
	first, _ := utf8.DecodeRuneInString(tag)
	return unicode.IsUpper(first) || strings.Contains(tag, ".")
}

func (p *parser) jsx(start lexer.Position) Node {
	p.enter()
	defer func() { p.depth-- }()

	opening := p.tokens.At(p.index - 1)
	if p.take(">") {
		children := p.jsxChildren(false)
		p.jsxClosingTag("", opening)
		return &Fragment{p.location(JSXFragment, start), children}
	}
	tag, reference := p.jsxName()
	if !isJSXComponent(tag) {
		reference = nil
	}
	attributes := make([]Node, 0)
	for !p.is(">") && !p.is("/") {
		attributeStart := p.position()
		if p.take("{") {
			p.expect("...")
			value := p.expression(1)
			p.expect("}")
			attributes = append(attributes, &JSXContainer{p.location(JSXSpreadAttribute, attributeStart), value})
			continue
		}
		name := p.identifier().Name
		var value Node
		if p.take("=") {
			if p.take("{") {
				value = p.jsxContainer(p.tokens.StartAt(p.index - 1))
			} else if p.tokens.KindAt(p.index) == lexer.String {
				value = p.primary()
			} else {
				p.fail("Expected JSX attribute value")
			}
		}
		attributes = append(attributes, &JSXAttribute{p.location(JSXAttributeKind, attributeStart), name, value})
	}
	selfClosing := p.take("/")
	p.expect(">")
	children := make([]Node, 0)
	if !selfClosing {
		children = p.jsxChildren(false)
		p.jsxClosingTag(tag, opening)
	}
	return &JSX{p.location(JSXElement, start), tag, attributes, children, selfClosing, reference}
}

func (p *parser) jsxName() (string, Node) {
	first := p.identifier()
	tag := first.Name
	var reference Node = first
	for p.take(".") {
		property := p.identifier()
		tag += "." + property.Name
		reference = &Member{Base: p.location(MemberExpression, first.Range.Start), Object: reference, Property: property}
	}
	return tag, reference
}

func (p *parser) jsxClosingTag(tag string, opening lexer.Token) {
	start := p.index
	p.expect("<")
	p.expect("/")
	if tag != "" {
		closing, _ := p.jsxName()
		if closing != tag {
			if p.editorRecovery {
				p.recovered = append(p.recovered, &Error{
					Message: "JSX element <" + tag + "> is missing closing tag </" + tag + ">",
					Token:   opening,
				})
				p.index = start
				return
			}
			p.fail("Expected JSX closing tag '" + tag + "'")
		}
	}
	if !p.is(">") && p.editorRecovery && tag == "" {
		p.index = start
		return
	}
	p.expect(">")
}

func (p *parser) jsxMarker(prefix, name string) bool {
	if !p.is("{") || p.index+2 >= p.tokens.Len() {
		return false
	}
	marker, keyword := p.tokens.At(p.index+1), p.tokens.At(p.index+2)
	return marker.Kind == lexer.Symbol && marker.Value.String() == prefix && keyword.Kind == lexer.Identifier &&
		(name == "" || keyword.Value.String() == name)
}

func (p *parser) jsxChildren(inBlock bool) []Node {
	children := make([]Node, 0)
	for {
		start := p.position()
		switch {
		case p.is("<"):
			if next := p.tokens.At(p.index + 1); next.Kind == lexer.Symbol && next.Value.String() == "/" {
				return children
			}
			p.advance()
			children = append(children, p.jsx(start))
		case inBlock && (p.jsxMarker(":", "") || p.jsxMarker("/", "")):
			return children
		case p.jsxMarker("#", "for") || p.jsxMarker("#", "if"):
			children = append(children, p.jsxBlock(start))
		case p.take("{"):
			if !p.take("}") {
				children = append(children, p.jsxContainer(start))
			}
		case p.tokens.KindAt(p.index) == lexer.JSXText:
			text := normalizeJSXText(p.advance().Value.String())
			if text != "" {
				children = append(children, &JSXText{p.location(JSXTextKind, start), text})
			}
		default:
			p.fail("Expected JSX child or closing tag")
		}
	}
}

func (p *parser) jsxBlock(start lexer.Position) *JSXContainer {
	p.enter()
	defer func() { p.depth-- }()

	p.expect("{")
	p.expect("#")
	name := p.identifier().Name
	var expression Node
	if name == "for" {
		expression = p.jsxFor(start)
	} else {
		expression = p.jsxIf(start)
	}
	return &JSXContainer{p.location(JSXExpressionContainer, start), expression}
}

func (p *parser) jsxBody() Node {
	p.expect("}")
	start := p.tokens.StartAt(p.index - 1)
	children := p.jsxChildren(true)
	if len(children) == 1 {
		switch child := children[0].(type) {
		case *JSXContainer:
			return child.Expression
		case *JSX, *Fragment:
			return child
		}
	}
	return &Fragment{p.location(JSXFragment, start), children}
}

func (p *parser) jsxBlockEnd(name string) {
	p.expect("{")
	p.expect("/")
	p.expect(name)
	p.expect("}")
}

func (p *parser) jsxFor(start lexer.Position) Node {
	iterator := p.identifier()
	kind := p.identifier().Name
	if kind != "in" && kind != "of" {
		p.fail("Expected 'of' or 'in' in JSX for block")
	}
	iterable := p.expression(1)
	body := p.jsxBody()
	p.jsxBlockEnd("for")
	return &Comprehension{p.location(ArrayComprehension, start), iterator, iterable, body, kind}
}

func (p *parser) jsxIf(start lexer.Position) Node {
	type branch struct{ test, body Node }
	var branches []branch
	var otherwise Node = &Literal{Base: p.location(NullLiteral, start)}
	for {
		branches = append(branches, branch{p.expression(1), p.jsxBody()})
		if !p.jsxMarker(":", "else") {
			break
		}
		p.expect("{")
		p.expect(":")
		p.expect("else")
		if !p.take("if") {
			otherwise = p.jsxBody()
			break
		}
	}
	p.jsxBlockEnd("if")
	for index := len(branches) - 1; index >= 0; index-- {
		item := branches[index]
		otherwise = &Conditional{p.location(ConditionalExpression, item.test.Location().Start), item.test, item.body, otherwise}
	}
	return otherwise
}

func (p *parser) jsxContainer(start lexer.Position) *JSXContainer {
	var value Node
	if p.is("}") {
		value = Base{Kind: UndefinedLiteral, Range: p.peek().Range}
	} else {
		value = p.expression(1)
	}
	p.expect("}")
	return &JSXContainer{p.location(JSXExpressionContainer, start), value}
}

func normalizeJSXText(raw string) string {
	lines := strings.Split(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(raw), "\n")
	var parts []string
	for i, line := range lines {
		if i > 0 {
			line = strings.TrimLeft(line, " \t")
		}
		if i < len(lines)-1 {
			line = strings.TrimRight(line, " \t")
		}
		if line != "" {
			parts = append(parts, line)
		}
	}
	return strings.Join(parts, " ")
}
