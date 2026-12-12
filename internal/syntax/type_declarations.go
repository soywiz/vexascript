package syntax

import "github.com/soywiz/vexascript/internal/lexer"

type TypeAlias struct {
	Base
	Name           *Identifier      `json:"name"`
	TargetType     *Identifier      `json:"targetType"`
	TypeParameters []*TypeParameter `json:"typeParameters,omitempty"`
}

type Interface struct {
	Base
	Name           *Identifier      `json:"name"`
	Members        []Node           `json:"members"`
	TypeParameters []*TypeParameter `json:"typeParameters,omitempty"`
	ExtendsTypes   []*Identifier    `json:"extendsTypes,omitempty"`
}

type InterfaceProperty struct {
	Base
	Name            *Identifier `json:"name"`
	TypeAnnotation  *Identifier `json:"typeAnnotation"`
	DeclarationKind string      `json:"declarationKind,omitempty"`
	Optional        bool        `json:"optional,omitempty"`
}

type InterfaceMethod struct {
	Base
	Name            *Identifier      `json:"name"`
	Parameters      []*Parameter     `json:"parameters"`
	ReturnType      *Identifier      `json:"returnType,omitempty"`
	TypeParameters  []*TypeParameter `json:"typeParameters,omitempty"`
	Optional        bool             `json:"optional,omitempty"`
	DeclarationKind string           `json:"declarationKind,omitempty"`
}

func (p *parser) typeAlias(start lexer.Position) *TypeAlias {
	name := p.identifier()
	var parameters []*TypeParameter
	if p.take("<") {
		parameters = p.typeParameters()
	}
	p.expect("=")
	target := p.typeAnnotation()
	node := &TypeAlias{p.location(TypeAliasStatement, start), name, target, parameters}
	p.endStatement()
	return node
}

func (p *parser) interfaceStatement(start lexer.Position) *Interface {
	node := &Interface{Name: p.identifier(), Members: make([]Node, 0)}
	if p.take("<") {
		node.TypeParameters = p.typeParameters()
	}
	if p.take("extends") {
		for {
			node.ExtendsTypes = append(node.ExtendsTypes, p.typeAnnotation())
			if !p.take(",") {
				break
			}
		}
	}
	if p.take("{") {
		for !p.take("}") {
			if !p.take(";") {
				node.Members = append(node.Members, p.interfaceMember())
				p.endStatement()
			}
		}
	} else if p.typeScript {
		p.fail("Expected '{' to start interface body")
	}
	node.Base = p.location(InterfaceStatement, start)
	return node
}

func (p *parser) interfaceMember() Node {
	if p.is("(") || p.is("<") {
		var typeParameters []*TypeParameter
		if p.take("<") {
			typeParameters = p.typeParameters()
		}
		open := p.peek()
		parameters := p.parameters()
		returnType := p.returnAnnotation()
		name := &Identifier{Base{Kind: IdentifierKind, Range: open.Range}, "call"}
		return &InterfaceMethod{
			Base: p.location(InterfaceMethodMember, open.Range.Start), Name: name,
			Parameters: parameters, ReturnType: returnType, TypeParameters: typeParameters,
		}
	}
	if p.is("readonly") && p.tokens[min(p.index+1, len(p.tokens)-1)].Kind == lexer.Identifier {
		p.advance()
	}
	variableKind := p.declarationKind()
	var functionKind string
	if p.is("fun") || p.is("fn") || p.is("func") || p.is("function") {
		functionKind = p.advance().Value.String()
	}
	start := p.position()
	name := p.identifier()
	optional := p.take("?")
	var parameters []*TypeParameter
	if p.take("<") {
		parameters = p.typeParameters()
	}
	if p.is("(") {
		values := p.parameters()
		returnType := p.returnAnnotation()
		return &InterfaceMethod{p.location(InterfaceMethodMember, start), name, values, returnType, parameters, optional, functionKind}
	}
	p.expect(":")
	annotation := p.typeAnnotation()
	return &InterfaceProperty{p.location(InterfacePropertyMember, start), name, annotation, variableKind, optional}
}
