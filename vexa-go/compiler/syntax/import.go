package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type ImportBinding struct {
	Base
	Imported *Identifier `json:"imported"`
	Local    *Identifier `json:"local,omitempty"`
	TypeOnly bool        `json:"typeOnly,omitempty"`
}

func (b *ImportBinding) BoundName() *Identifier {
	if b.Local != nil {
		return b.Local
	}
	return b.Imported
}

type Import struct {
	Base
	Specifiers      []*ImportBinding `json:"specifiers"`
	From            *Literal         `json:"from"`
	DefaultImport   *Identifier      `json:"defaultImport,omitempty"`
	NamespaceImport *Identifier      `json:"namespaceImport,omitempty"`
	TypeOnly        bool             `json:"typeOnly,omitempty"`
	SideEffectOnly  bool             `json:"sideEffectOnly,omitempty"`
}

func (i *Import) BindingIdentifiers() []*Identifier {
	names := make([]*Identifier, 0, len(i.Specifiers)+2)
	if i.DefaultImport != nil {
		names = append(names, i.DefaultImport)
	}
	if i.NamespaceImport != nil {
		names = append(names, i.NamespaceImport)
	}
	for _, specifier := range i.Specifiers {
		names = append(names, specifier.BoundName())
	}
	return names
}

func (i *Import) Path() string {
	return i.From.Value.(lexer.Text).String()
}

func (m *Member) ImportMetadata() bool {
	object, identifier := m.Object.(*Identifier)
	property, named := m.Property.(*Identifier)
	return !m.Computed && identifier && object.Name == "import" && named && property.Name == "meta"
}

func (c *Call) DynamicImport() bool {
	callee, ok := c.Callee.(*Identifier)
	return ok && callee.Name == "import"
}

func (c *Call) StaticImportPath() (string, bool) {
	if !c.DynamicImport() || len(c.Args) != 1 {
		return "", false
	}
	literal, ok := c.Args[0].(*Literal)
	if !ok || literal.Kind != StringLiteral {
		return "", false
	}
	return literal.Value.(lexer.Text).String(), true
}

func (i *Import) Runtime() bool {
	if i.TypeOnly {
		return false
	}
	if i.SideEffectOnly || i.DefaultImport != nil || i.NamespaceImport != nil {
		return true
	}
	for _, specifier := range i.Specifiers {
		if !specifier.TypeOnly {
			return true
		}
	}
	return false
}

func (p *parser) startsImportExpression() bool {
	return p.tokenAfterIs("(") || p.tokenAfterIs(".")
}

func (p *parser) importStatement() *Import {
	start := p.position()
	p.expect("import")
	node := &Import{Specifiers: make([]*ImportBinding, 0)}
	if p.tokens.KindAt(p.index) == lexer.String {
		node.SideEffectOnly = true
	} else {
		node.TypeOnly = p.is("type") && !p.tokenAfterIs("from") && !p.tokenAfterIs(",")
		if node.TypeOnly {
			p.advance()
		}
		// In .d.ts files a CommonJS namespace alias can precede unrelated
		// ambient modules. Keep parsing after the require binding.
		if p.declarationFile && p.tokenAfterIs("=") {
			node.NamespaceImport = p.identifier()
			p.expect("=")
			p.expect("require")
			p.expect("(")
			node.From = p.moduleSpecifier()
			p.expect(")")
			node.Base = p.location(ImportStatement, start)
			p.endStatement()
			return node
		}
		switch {
		case p.is("{") || p.is("*"):
			p.importClause(node)
		default:
			node.DefaultImport = p.identifier()
			if p.take(",") {
				p.importClause(node)
			}
		}
		p.expect("from")
	}
	node.From = p.moduleSpecifier()
	node.Base = p.location(ImportStatement, start)
	p.endStatement()
	return node
}

func (p *parser) moduleSpecifier() *Literal {
	if p.tokens.KindAt(p.index) != lexer.String {
		p.fail("Expected module specifier")
	}
	token := p.advance()
	return &Literal{Base: Base{Kind: StringLiteral, Range: token.Range}, Value: token.Value}
}

// A value named "type" may be renamed with "as". The type named "as"
// can itself be renamed, as in "type as as A".
func (p *parser) takeTypeModifier() bool {
	if !p.is("type") || p.lookahead(1).Kind != lexer.Identifier {
		return false
	}
	if p.tokenAfterIs("as") && p.lookahead(2).Kind == lexer.Identifier &&
		!(p.lookahead(2).Value.String() == "as" && p.lookahead(3).Kind == lexer.Identifier) {
		return false
	}
	p.advance()
	return true
}

func (p *parser) importClause(node *Import) {
	if p.take("*") {
		p.expect("as")
		node.NamespaceImport = p.identifier()
		return
	}
	p.expect("{")
	for !p.take("}") {
		start := p.position()
		typeOnly := p.takeTypeModifier()
		imported, _ := p.overloadedName(p.identifier())
		var local *Identifier
		if p.take("as") || p.take("::") {
			local = p.identifier()
		}
		node.Specifiers = append(node.Specifiers, &ImportBinding{p.location(ImportSpecifier, start), imported, local, typeOnly})
		if !p.take(",") {
			p.expect("}")
			break
		}
	}
}
