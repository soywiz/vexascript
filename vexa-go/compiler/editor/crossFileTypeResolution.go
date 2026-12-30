package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// A declaration from an ambient namespace can carry the caller's path.
// Require node identity in the current AST before using a local range.
func (doc *Document) localInterfaceProperty(member *syntax.Member) *syntax.InterfaceProperty {
	file, declaration := doc.Analysis.MemberSource(member)
	if declaration == nil || file == "" || URI(file) != doc.URI {
		return nil
	}
	for _, statement := range doc.Program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if owner, ok := statement.(*syntax.Interface); ok {
			for _, child := range owner.Members {
				if field, ok := child.(*syntax.InterfaceProperty); ok && field.Name == declaration {
					return field
				}
			}
		}
	}
	return nil
}

// Follow a binding's annotation in its declaration scope, including a
// local generic alias. Destructuring and foreign documents own other ranges.
func (doc *Document) bindingObjectType(id *syntax.Identifier) *syntax.Identifier {
	binding := doc.Analysis.Bindings[id]
	if binding == nil {
		return nil
	}
	var annotation *syntax.Identifier
	switch node := binding.Declaration.(type) {
	case *syntax.Parameter:
		if node.Name == binding.Name {
			annotation = node.TypeAnnotation
		}
	case *syntax.Variable:
		if node.Name == binding.Name {
			annotation = node.TypeAnnotation
		}
	}
	if annotation == nil || strings.HasPrefix(annotation.Name, "{") {
		return annotation
	}
	name, _, _ := strings.Cut(annotation.Name, "<")
	file, declaration := doc.Analysis.TypeDeclaration(name, annotation.Range.Start.Offset)
	if alias, ok := declaration.(*syntax.TypeAlias); ok && file != "" && URI(file) == doc.URI {
		return alias.TargetType
	}
	return nil
}
