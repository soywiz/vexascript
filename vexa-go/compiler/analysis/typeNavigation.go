package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// HasNamedTypeReference checks the named types that the analyzer reads from an annotation.
func HasNamedTypeReference(annotation *syntax.Identifier, name string) bool {
	return slices.Contains(annotationTypeNames(annotation.Name), name)
}

// TypeDeclaration locates a named type in the annotation's lexical context.
func (r *Result) TypeDeclaration(name string, offset int) (string, syntax.Node) {
	for current := r.lexicalScope(offset); current != nil; current = current.parent {
		for _, parameter := range current.declaredTypeParameters {
			if parameter.Name.Name == name {
				return current.filePath(), parameter
			}
		}
		if class := current.classDeclarations[name]; class != nil {
			return current.declarationPath(class.Declaration), class.Declaration
		}
		if alias, exists := current.aliases[name]; exists && alias.definition != nil {
			return alias.scope.declarationPath(alias.definition), alias.definition
		}
		if imported := current.importedType(name); imported.Declaration != nil {
			return imported.SourcePath, imported.Declaration
		}
		if binding := current.names[name]; binding != nil && binding.Kind == "enum" {
			return binding.SourcePath(), binding.Declaration
		}
	}
	return "", nil
}
