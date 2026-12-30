package syntax

import (
	"bytes"
	"encoding/json"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type variableDeclarators []*Variable

func (declarations variableDeclarators) MarshalJSON() ([]byte, error) {
	type entry struct {
		Base
		Name           Node        `json:"name"`
		TypeAnnotation *Identifier `json:"typeAnnotation,omitempty"`
		Initializer    Node        `json:"initializer,omitempty"`
		Delegate       Node        `json:"delegate,omitempty"`
	}
	snapshot := make([]entry, 0, len(declarations))
	for _, declarator := range declarations {
		snapshot = append(snapshot, entry{declarator.Base, declarator.Name, declarator.TypeAnnotation,
			declarator.Initializer, declarator.Delegate})
	}
	var output bytes.Buffer
	encoder := json.NewEncoder(&output)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(snapshot)
	return output.Bytes(), err
}

// Declarators returns every binding in the statement in source order.
func (v *Variable) Declarators() []*Variable {
	if len(v.Declarations) == 0 {
		return []*Variable{v}
	}
	return v.Declarations
}

func (v *Variable) BindingIdentifiers() []*Identifier {
	var names []*Identifier
	for _, declarator := range v.Declarators() {
		names = append(names, BindingIdentifiers(declarator.Name)...)
	}
	return names
}

func (p *parser) variable(start lexer.Position, declared bool) *Variable {
	kind := p.advance().Value.String()
	unchecked := kind == "var" && p.take("!")
	var parameters []*TypeParameter
	if p.take("<") {
		parameters = p.typeParameters()
	}
	declarationStart := p.position()
	var name Node
	if p.editorRecovery && p.is("=") {
		p.recovered = append(p.recovered, &Error{Message: "Expected identifier in variable declaration", Token: p.peek()})
		name = &Identifier{Base: p.location(IdentifierKind, declarationStart)}
	} else {
		name = p.binding()
	}
	var receiver *Identifier
	var arguments []*Identifier
	if id, ok := name.(*Identifier); ok {
		id, arguments = p.receiverTypeSuffix(id)
		if p.take("<") {
			arguments = p.typeIdentifiers()
		}
		if p.take(".") {
			receiver = id
			name = p.identifier()
		}
	}
	first := p.variableDeclarator(declarationStart, kind, name, declared, unchecked, receiver != nil)
	statement := *first
	statement.ReceiverType = receiver
	statement.ReceiverTypeArguments = arguments
	statement.TypeParameters = parameters
	if receiver != nil && statement.Initializer == nil && statement.Delegate == nil && p.is("{") {
		statement.Accessors = p.propertyAccessors(name.(*Identifier), statement.TypeAnnotation, "extension property accessor block")
	}
	if receiver == nil && p.is(",") {
		statement.Declarations = []*Variable{first}
		for p.take(",") {
			start := p.position()
			name := p.binding()
			part := p.variableDeclarator(start, kind, name, declared, unchecked, false)
			statement.Declarations = append(statement.Declarations, part)
		}
	}
	statement.Base = p.location(VariableStatement, start)
	return &statement
}

func (p *parser) variableDeclarator(start lexer.Position, kind string, name Node, declared, unchecked, extension bool) *Variable {
	annotation := p.annotation()
	var value, delegate Node
	if p.take("=") || extension && p.take("=>") {
		value = p.expression(1)
	} else if p.take("by") {
		delegate = p.expression(1)
	}
	return &Variable{
		Base: p.location(VariableDeclaratorKind, start), DeclarationKind: kind, Name: name, Declared: declared, Delegate: delegate,
		TypeAnnotation: annotation, Initializer: value, Unchecked: unchecked,
	}
}
