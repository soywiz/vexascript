package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) resolveConstructorSignature(d *Document, callee syntax.Node) *syntax.Class {
	id, ok := callee.(*syntax.Identifier)
	if !ok {
		return nil
	}
	if binding := d.Analysis.Bindings[id]; binding != nil {
		if class, ok := binding.Declaration.(*syntax.Class); ok {
			return class
		}
		// A resolved value import is authoritative. Looking for a constructor
		// on disk would reanalyze the runtime module for every call argument.
		if declaration := binding.ImportedDeclaration(); declaration != nil {
			class, _ := declaration.(*syntax.Class)
			return class
		}
		if binding.Kind == "class" || binding.Kind == "import" {
			hierarchy := newMethodHierarchy(w, d)
			if owner := hierarchy.resolveType(hierarchy.path, id.Name, false); owner != nil {
				return hierarchy.document(owner.path).classDeclarations()[owner.name]
			}
		}
	}
	return nil
}

func constructorParameterLabels(class *syntax.Class) []string {
	var labels []string
	for _, parameter := range class.PrimaryParameters {
		labels = append(labels, constructorParameterLabel(parameter.Name.Name, parameter.TypeAnnotation, parameter.DefaultValue != nil, false))
	}
	if class.PrimaryParameters == nil {
		if method := classConstructor(class); method != nil {
			for _, parameter := range method.Parameters {
				if identifier, ok := parameter.Name.(*syntax.Identifier); ok && identifier.Name != "this" {
					labels = append(labels, constructorParameterLabel(identifier.Name, parameter.TypeAnnotation, parameter.Optional || parameter.DefaultValue != nil, parameter.Rest))
				}
			}
		}
	}
	return labels
}
