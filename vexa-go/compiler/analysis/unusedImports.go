package analysis

import (
	"strings"
	"unicode"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) recordImportTypes(origin *scope, annotations ...*syntax.Identifier) {
	if r.importTypeUses == nil {
		return
	}
	for _, annotation := range annotations {
		if annotation != nil {
			for _, name := range annotationTypeNames(annotation.Name) {
				r.recordTypeImportUse(name, origin)
			}
		}
	}
}

func (r *Result) recordTypeImportUse(name string, origin *scope) {
	for current := origin; current != nil; current = current.parent {
		for _, parameter := range current.declaredTypeParameters {
			if parameter.Name.Name == name {
				return
			}
		}
		if binding := current.names[name]; binding != nil {
			if _, imported := binding.Declaration.(*syntax.Import); imported {
				r.importTypeUses[binding] = true
			}
			return
		}
	}
}

func (r *Result) usedExtensionImports(used map[string]bool) {
	declarations := make(map[syntax.Node]bool)
	for _, call := range r.OperatorCalls {
		declarations[call.Declaration] = true
	}
	for _, extension := range r.IndexReads {
		declarations[extension.Declaration] = true
	}
	for _, extension := range r.IndexWrites {
		declarations[extension.Declaration] = true
	}
	runtime := make(map[string]bool)
	for _, call := range r.ExtensionCalls {
		runtime[call.Name] = true
	}
	for _, getter := range r.GetterCalls {
		runtime[getter] = true
	}
	for name, extensions := range r.ImportedExtensions {
		for _, extension := range extensions {
			if declarations[extension.Declaration] || runtime[extension.RuntimeName] || runtime[extension.Setter] {
				used[name] = true
				break
			}
		}
	}
}

// UnusedImports returns unused bound names in source order for editor hints.
func (r *Result) UnusedImports() []*syntax.Identifier {
	var imports []*syntax.Identifier
	for _, statement := range r.program.Body {
		if declaration, ok := statement.(*syntax.Import); ok {
			imports = append(imports, declaration.BindingIdentifiers()...)
		}
	}
	if len(imports) == 0 {
		return nil
	}
	used := make(map[*syntax.Identifier]bool)
	names := make(map[string]bool)
	for identifier, binding := range r.Bindings {
		if identifier != binding.Name {
			used[binding.Name] = true
		}
		// A bare property inside a receiver lambda has no Member node.
		// Count the resolved accessor, never a local with the same name.
		if implicit, ok := r.implicitExtensions[binding]; ok && implicit.Extension.imported && implicit.Extension.Getter {
			names[implicit.Extension.Name] = true
		}
	}
	syntax.WalkNodes(r.program, func(node syntax.Node) bool {
		switch node := node.(type) {
		case *syntax.Import:
			return false
		case *syntax.Identifier:
			parts := strings.FieldsFunc(node.Name, func(ch rune) bool {
				return ch != '_' && ch != '$' && !unicode.IsLetter(ch) && !unicode.IsNumber(ch)
			})
			for _, part := range parts {
				if part != node.Name {
					names[part] = true
				}
			}
		}
		return true
	}, nil)
	r.usedExtensionImports(names)
	var unused []*syntax.Identifier
	for _, name := range imports {
		if !used[name] && !r.importTypeUses[r.Bindings[name]] && !names[name.Name] {
			unused = append(unused, name)
		}
	}
	return unused
}
