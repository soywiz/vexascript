package syntax

import (
	"bytes"
	"encoding/json"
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
