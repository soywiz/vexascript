package syntax

type Namespace struct {
	Base
	DeclarationKind string        `json:"declarationKind"`
	Body            *Block        `json:"body"`
	Names           []*Identifier `json:"names"`
}

type Enum struct {
	Base
	Name    *Identifier   `json:"name"`
	Members []*Enumerator `json:"members"`
	Const   bool          `json:"isConst,omitempty"`
}

type Enumerator struct {
	Base
	Name        *Identifier `json:"name"`
	Initializer Node        `json:"initializer,omitempty"`
}

func (p *parser) namespaceStatement() *Namespace {
	start := p.position()
	kind := p.advance().Value.String()
	names := []*Identifier{p.identifier()}
	for p.take(".") {
		names = append(names, p.identifier())
	}
	body := p.block()
	return &Namespace{p.location(NamespaceStatement, start), kind, body, names}
}

func (p *parser) enumStatement() *Enum {
	start := p.position()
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
	return &Enum{p.location(EnumStatement, start), name, members, constant}
}
