package syntax

import (
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type TypeAlias struct {
	Base
	Name           *Identifier      `json:"name"`
	TargetType     *Identifier      `json:"targetType"`
	Declared       bool             `json:"declared,omitempty"`
	TypeParameters []*TypeParameter `json:"typeParameters,omitempty"`
}

type Interface struct {
	Base
	Name           *Identifier      `json:"name"`
	Members        []Node           `json:"members"`
	Declared       bool             `json:"declared,omitempty"`
	TypeParameters []*TypeParameter `json:"typeParameters,omitempty"`
	ExtendsTypes   []*Identifier    `json:"extendsTypes,omitempty"`
}

type InterfaceProperty struct {
	Base
	Comments        []lexer.Comment `json:"-"`
	Name            *Identifier     `json:"name"`
	TypeAnnotation  *Identifier     `json:"typeAnnotation"`
	DeclarationKind string          `json:"declarationKind,omitempty"`
	Optional        bool            `json:"optional,omitempty"`
	Readonly        bool            `json:"-"`
}

type InterfaceMethod struct {
	Base
	CallSignature   bool             `json:"-"`
	Comments        []lexer.Comment  `json:"-"`
	Name            *Identifier      `json:"name"`
	Parameters      []*Parameter     `json:"parameters"`
	ReturnType      *Identifier      `json:"returnType,omitempty"`
	TypeParameters  []*TypeParameter `json:"typeParameters,omitempty"`
	Optional        bool             `json:"optional,omitempty"`
	DeclarationKind string           `json:"declarationKind,omitempty"`
	Accessor        string           `json:"accessorKind,omitempty"`
	Computed        bool             `json:"computed,omitempty"`
	ComputedKey     Node             `json:"computedKey,omitempty"`
}

func (p *parser) typeAlias(start lexer.Position) *TypeAlias {
	name := p.identifier()
	var parameters []*TypeParameter
	if p.take("<") {
		parameters = p.typeParameters()
	}
	p.expect("=")
	target := p.typeAnnotation()
	node := &TypeAlias{p.location(TypeAliasStatement, start), name, target, p.ambientDepth > 0, parameters}
	p.endStatement()
	return node
}

func (p *parser) interfaceStatement(start lexer.Position) *Interface {
	node := &Interface{Name: p.identifier(), Members: make([]Node, 0), Declared: p.ambientDepth > 0}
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
				if member := p.interfaceMember(); member != nil {
					node.Members = append(node.Members, member)
				}
				if !p.take(",") {
					p.endStatement()
				}
			}
		}
	} else if p.typeScript {
		p.fail("Expected '{' to start interface body")
	}
	node.Base = p.location(InterfaceStatement, start)
	return node
}

func (p *parser) interfaceMember() Node {
	comments := p.peek().Comments()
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
			Base: p.location(InterfaceMethodMember, open.Range.Start), Name: name, Comments: comments, CallSignature: true,
			Parameters: parameters, ReturnType: returnType, TypeParameters: typeParameters,
		}
	}
	readonly := p.is("readonly") && !p.tokenAfterIs(":") && !p.tokenAfterIs("?") && !p.tokenAfterIs("(")
	if readonly {
		p.advance()
	}
	variableKind := p.declarationKind()
	functionStart := p.position()
	var functionKind, accessor string
	if next := p.tokens.At(min(p.index+1, p.tokens.Len()-1)); next.Kind == lexer.Identifier &&
		(p.is("fun") || p.is("fn") || p.is("func") || p.is("function") || p.is("get") || p.is("set")) {
		if p.is("get") || p.is("set") {
			accessor = p.advance().Value.String()
		} else {
			functionKind = p.advance().Value.String()
		}
	}
	start := p.position()
	var name *Identifier
	var key Node
	if p.take("[") {
		indexStart := p.index - 1
		if p.tokenAfterIs(":") {
			p.identifier()
			p.expect(":")
			indexType := p.typeText()
			p.expect("]")
			name = &Identifier{p.location(IdentifierKind, start), "[" + indexType + "]"}
		} else {
			key = p.expression(1)
			p.expect("]")
			name = &Identifier{p.location(IdentifierKind, start), p.compactTypeTextFrom(indexStart)}
		}
	} else {
		name = p.propertyName()
	}
	optional := p.take("?")
	var parameters []*TypeParameter
	if p.take("<") {
		parameters = p.typeParameters()
	}
	if p.is("(") {
		values := p.parameters()
		returnType := p.returnAnnotation()
		return &InterfaceMethod{
			Base: p.location(InterfaceMethodMember, functionStart), Name: name, Parameters: values, ReturnType: returnType, Comments: comments,
			TypeParameters: parameters, Optional: optional, DeclarationKind: functionKind, Accessor: accessor, Computed: key != nil, ComputedKey: key,
		}
	}
	p.expect(":")
	annotation := p.typeAnnotation()
	if key != nil {
		return nil
	}
	return &InterfaceProperty{p.location(InterfacePropertyMember, start), comments, name, annotation, variableKind, optional, readonly}
}

func (p *parser) propertyName() *Identifier {
	token := p.peek()
	switch token.Kind {
	case lexer.String, lexer.Number:
		p.advance()
		return &Identifier{p.location(IdentifierKind, token.Range.Start), compactTypeText(slices.Values([]lexer.Token{token}))}
	default:
		return p.identifier()
	}
}
