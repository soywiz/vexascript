package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type Namespace struct {
	Base
	DeclarationKind string        `json:"declarationKind"`
	Body            *Block        `json:"body"`
	Declared        bool          `json:"declared,omitempty"`
	Global          bool          `json:"globalAugmentation,omitempty"`
	Names           []*Identifier `json:"names,omitempty"`
	ExternalModule  *Literal      `json:"externalModuleName,omitempty"`
}

type Enum struct {
	Base
	Name       *Identifier   `json:"name"`
	Members    []*Enumerator `json:"members"`
	Const      bool          `json:"isConst,omitempty"`
	Declared   bool          `json:"declared,omitempty"`
	TypeScript bool          `json:"-"`
}

type Enumerator struct {
	Base
	Name        *Identifier `json:"name"`
	Initializer Node        `json:"initializer,omitempty"`
}

func (p *parser) namespaceStatement(start lexer.Position, declared bool) *Namespace {
	kind := p.advance().Value.String()
	decl := &Namespace{DeclarationKind: kind, Declared: declared}
	switch {
	case kind == "global":
		decl.DeclarationKind, decl.Global = "namespace", true
	case declared && kind == "module" && p.peek().Kind == lexer.String:
		decl.ExternalModule = p.moduleSpecifier()
	default:
		decl.Names = append(decl.Names, p.identifier())
		for p.take(".") {
			decl.Names = append(decl.Names, p.identifier())
		}
	}
	if declared {
		p.ambientDepth++
	}
	decl.Body = p.block()
	if declared {
		p.ambientDepth--
	}
	decl.Base = p.location(NamespaceStatement, start)
	return decl
}

func (p *parser) enumStatement(start lexer.Position, declared bool) *Enum {
	constant := p.take("const")
	p.expect("enum")
	name := p.identifier()
	p.expect("{")
	members := make([]*Enumerator, 0)
	for !p.take("}") {
		memberStart := p.position()
		memberName := p.identifier()
		var value Node
		if p.take("=") {
			value = p.expression(1)
		}
		members = append(members, &Enumerator{p.location(EnumMember, memberStart), memberName, value})
		if !p.take(",") && !p.take(";") {
			p.expect("}")
			break
		}
	}
	return &Enum{
		Base: p.location(EnumStatement, start), Name: name, Members: members,
		Const: constant, Declared: declared, TypeScript: p.typeScript,
	}
}
