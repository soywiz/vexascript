package editor

import (
	"path/filepath"

	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Use the checked callee before walking the hierarchy by name.
func (doc *Document) selectedMethodDefinition(access *syntax.Member) *Location {
	if doc.Analysis == nil || access == nil || access.Computed {
		return nil
	}
	property, ok := access.Property.(*syntax.Identifier)
	if !ok {
		return nil
	}
	name := methodName(doc.Analysis.MemberDeclaration(access))
	if name == nil {
		return nil
	}
	path, _ := doc.Analysis.MemberSource(access)
	if binding := doc.Analysis.Bindings[property]; binding != nil {
		path = binding.SourcePath()
	}
	if path == "" {
		return nil
	}
	return &Location{URI(path), LSPRange(name)}
}

// The source side of a re-export has no binding in the forwarding file.
func (w Workspace) reexportAt(doc *Document, pos Position, preserveAliases bool) (modulegraph.LocalExport, *syntax.Identifier) {
	for from, spec := range doc.namedReexports(false) {
		selected := spec.LocalIdentifier()
		if LSPRange(spec.Exported).contains(pos) {
			selected = spec.Exported
		} else if !LSPRange(selected).contains(pos) {
			continue
		}
		path, ok := FilePath(doc.URI)
		if !ok {
			break
		}
		if preserveAliases && spec.Local != nil && selected == spec.Exported && filepath.Ext(path) == ".vx" {
			return modulegraph.LocalExport{Path: path, Name: selected, PublicAlias: true}, selected
		}
		source := modulegraph.LocalExportSource(path, from, spec.LocalName(), preserveAliases, w.openProgram)
		if source.Name != nil {
			return source, selected
		}
		break
	}
	return modulegraph.LocalExport{}, nil
}

// SymbolDefinition resolves both import specifiers and usages of local bindings.
func (w Workspace) SymbolDefinition(doc *Document, pos Position) *Location {
	if doc == nil {
		return nil
	}
	if target, _ := w.reexportAt(doc, pos, false); target.Name != nil {
		return &Location{URI(target.Path), LSPRange(target.Name)}
	}
	if parameter, _ := doc.documentationParameterAt(pos); parameter != nil {
		return &Location{doc.URI, LSPRange(parameter)}
	}
	if opening, _, found := doc.openingJSXReference(pos); found {
		pos = opening
	}
	if definition := doc.resolveJsxDefinition(pos); definition != nil {
		return definition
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
