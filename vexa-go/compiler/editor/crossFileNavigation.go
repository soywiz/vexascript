package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// The source side of a re-export has no binding in the forwarding file.
func (w Workspace) reexportAt(doc *Document, pos Position) (*Location, *syntax.Identifier) {
	for from, local := range doc.namedReexports(false) {
		if !LSPRange(local).contains(pos) {
			continue
		}
		path, ok := FilePath(doc.URI)
		if !ok {
			return nil, nil
		}
		source, id := modulegraph.LocalExportSource(path, from, local.Name, w.openProgram)
		if id == nil {
			return nil, nil
		}
		return &Location{URI(source), LSPRange(id)}, local
	}
	return nil, nil
}

// SymbolDefinition resolves both import specifiers and usages of local bindings.
func (w Workspace) SymbolDefinition(doc *Document, pos Position) *Location {
	if doc == nil {
		return nil
	}
	if target, _ := w.reexportAt(doc, pos); target != nil {
		return target
	}
	if parameter, _ := doc.documentationParameterAt(pos); parameter != nil {
		return &Location{doc.URI, LSPRange(parameter)}
	}
	if opening, _, found := doc.openingJSXReference(pos); found {
		pos = opening
	}
	if property, _ := doc.intrinsicJSXTagAt(pos); property.Declaration != nil {
		if property.SourcePath != "" {
			return &Location{URI(property.SourcePath), LSPRange(property.Declaration)}
		}
		return &Location{doc.URI, LSPRange(property.Declaration)}
	}
	if property, _ := doc.jsxAttributeAt(pos); property.Declaration != nil {
		if property.SourcePath != "" {
			return &Location{URI(property.SourcePath), LSPRange(property.Declaration)}
		}
		return &Location{doc.URI, LSPRange(property.Declaration)}
	}
	if navigation := w.namedArgumentNavigation(doc, pos); navigation != nil {
		return &navigation.location
	}
	if navigation := w.baseConstructorNavigation(doc, pos); navigation != nil {
		return &navigation.location
	}
	if navigation := doc.runtimeConstructorNavigation(pos); navigation != nil {
		return &navigation.location
	}
	if _, target := doc.contextualObjectProperty(pos); target != nil {
		return target
	}
	if target := doc.annotationDefinition(pos); target != nil {
		return target
	}
	path, hasPath := FilePath(doc.URI)
	binding, _ := doc.bindingAt(pos)
	if target, _ := doc.extensionAt(pos, binding); target != nil {
		return target
	}
	if hasPath {
		if target := w.namespaceMemberDefinition(path, doc, pos); target != nil {
			return target
		}
		if target := w.memberReferenceTarget(doc, binding); target.binding != nil {
			return &Location{target.doc.URI, LSPRange(target.binding.Name)}
		}
		if decl := importAt(doc, pos); decl != nil {
			if LSPRange(decl.From).contains(pos) {
				if target := modulegraph.ModuleSource(path, decl.Path(), w.openProgram); target != "" {
					return &Location{URI(target), Range{}}
				}
				return nil
			}
			if name := importNameAt(decl, pos); name != "" {
				if target := w.importedDefinition(path, decl, name); target != nil {
					return target
				}
			}
		} else if binding != nil {
			if decl, imported := binding.Declaration.(*syntax.Import); imported {
				name := ""
				if decl.DefaultImport == binding.Name {
					name = "default"
				} else if _, specifier := namedImport(binding); specifier != nil {
					name = specifier.Imported.Name
				}
				if name != "" {
					if target := w.importedDefinition(path, decl, name); target != nil {
						return target
					}
				}
			}
		}
	}
	if hasPath && binding == nil {
		if target, _, _ := w.inlineImportTypeReference(path, doc, pos); target != nil {
			return target
		}
		if navigation := w.typeQueryNavigation(doc, pos); navigation != nil {
			return &navigation.location
		}
	}
	if binding == nil {
		if navigation := doc.typeNavigationAt(pos); navigation != nil {
			if hasPath && navigation.location.URI != doc.URI {
				if target := w.importedAnnotationDefinition(path, doc, navigation.name); target != nil {
					return target
				}
			}
			return &navigation.location
		}
		if target := doc.runtimeTypeDefinition(pos); target != nil {
			return target
		}
		if target := doc.runtimeMemberDefinition(pos); target != nil {
			return target
		}
		return w.operatorDefinition(doc, pos)
	}
	if source := binding.SourcePath(); source != "" {
		return &Location{URI(source), LSPRange(binding.Name)}
	}
	return &Location{doc.URI, LSPRange(binding.Name)}
}
