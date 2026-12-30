package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type ExportBinding struct {
	Base
	Exported *Identifier `json:"exported"`
	Local    *Identifier `json:"local,omitempty"`
	TypeOnly bool        `json:"typeOnly,omitempty"`
}

func (binding *ExportBinding) LocalName() string {
	return binding.LocalIdentifier().Name
}

func (binding *ExportBinding) LocalIdentifier() *Identifier {
	if binding.Local != nil {
		return binding.Local
	}
	return binding.Exported
}

func (e *Export) Path() string {
	if e.From == nil {
		return ""
	}
	return e.From.Value.(lexer.Text).String()
}

func (p *parser) exportStatement(start lexer.Position) *Export {
	comments := p.tokens.At(p.index - 1).Comments()
	node := &Export{}
	if p.is("type") && (p.tokenAfterIs("{") || p.tokenAfterIs("*")) {
		p.advance()
		node.TypeOnly = true
	}
	switch {
	case p.take("*"):
		node.ExportAll = true
		if !node.TypeOnly && p.take("as") {
			node.NamespaceExport = p.identifier()
		}
		p.expect("from")
		node.From = p.moduleSpecifier()
		p.endStatement()
	case p.take("{"):
		bindings := p.exportBindings()
		node.Specifiers = &bindings
		if p.take("from") {
			node.From = p.moduleSpecifier()
		}
		p.endStatement()
	case p.take("as"):
		p.expect("namespace")
		node.NamespaceExport = p.identifier()
		p.endStatement()
	case p.declarationFile && p.take("import"):
		// In declarations, "export import A = B" re-exports the local B as A.
		alias := p.identifier()
		p.expect("=")
		local := p.identifier()
		p.endStatement()
		node.Specifiers = &[]*ExportBinding{{
			Base: p.location(ExportSpecifier, alias.Range.Start), Exported: alias, Local: local,
		}}
	case p.declarationFile && p.take("="):
		node.Default = true
		node.Assignment = true
		start := p.position()
		value := p.expression(1)
		node.Declaration = &Expression{p.location(ExpressionStatement, start), value}
		p.endStatement()
	case p.take("default"):
		node.Default = true
		if p.is("@") {
			node.Declaration = p.annotated(p.defaultExportDeclaration)
		} else {
			node.Declaration = p.defaultExportDeclaration()
		}
	default:
		node.Declaration = p.statement()
		switch node.Declaration.(type) {
		case *Variable, *Function, *Class, *Namespace, *Enum, *TypeAlias, *Interface, *AnnotationStatement:
		default:
			p.fail("Unsupported export declaration")
		}
	}
	if function, ok := node.Declaration.(*Function); ok && len(function.Comments) == 0 {
		function.Comments = comments
	}
	node.Base = p.location(ExportStatement, start)
	return node
}

func (p *parser) defaultExportDeclaration() Node {
	if (p.is("function") || p.is("class")) && !p.tokenAfterIs("extends") && !p.tokenAfterIs("implements") && p.tokens.At(min(p.index+1, p.tokens.Len()-1)).Kind == lexer.Identifier ||
		p.is("async") && p.tokenAfterIs("function") && p.tokens.At(min(p.index+2, p.tokens.Len()-1)).Kind == lexer.Identifier {
		return p.statement()
	}
	start := p.position()
	value := p.expression(1)
	expr := &Expression{p.location(ExpressionStatement, start), value}
	p.endStatement()
	return expr
}

func (p *parser) exportBindings() []*ExportBinding {
	bindings := make([]*ExportBinding, 0)
	for !p.take("}") {
		start := p.position()
		binding := &ExportBinding{}
		next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
		if p.is("type") && next.Kind == lexer.Identifier && next.Value.String() != "as" {
			p.advance()
			binding.TypeOnly = true
		}
		name := p.identifier()
		binding.Exported = name
		if p.take("as") {
			binding.Local = name
			binding.Exported = p.identifier()
		}
		binding.Base = p.location(ExportSpecifier, start)
		bindings = append(bindings, binding)
		if !p.take(",") {
			p.expect("}")
			break
		}
	}
	return bindings
}
