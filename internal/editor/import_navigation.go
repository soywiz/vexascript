package editor

import (
	"path/filepath"

	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
)

func (w Workspace) openProgram(path string) (*syntax.Program, bool) {
	if w.OpenDocument != nil {
		if doc := w.OpenDocument(URI(path)); doc != nil {
			return doc.Program, true
		}
	}
	return nil, false
}

func (w Workspace) ImportPathHover(doc *Document, pos Position) *Hover {
	path, ok := FilePath(doc.URI)
	if !ok {
		return nil
	}
	decl := importAt(doc, pos)
	if decl == nil || !LSPRange(decl.From).contains(pos) {
		return nil
	}
	specifier := decl.Path()
	target := modulegraph.ModuleSource(path, specifier, w.openProgram)
	if target == "" {
		target = specifier + " (unresolved)"
	} else {
		target = filepath.ToSlash(target)
	}
	return &Hover{Markup{"plaintext", "module: " + target}, LSPRange(decl.From)}
}

// SymbolDefinition resolves both import specifiers and usages of local bindings.
func (w Workspace) SymbolDefinition(doc *Document, pos Position) *Location {
	if doc == nil {
		return nil
	}
	if parameter, _ := doc.documentationParameterAt(pos); parameter != nil {
		return &Location{doc.URI, LSPRange(parameter)}
	}
	if property, _ := doc.jsxAttributeAt(pos); property.Declaration != nil {
		return &Location{doc.URI, LSPRange(property.Declaration)}
	}
	if declaration, _ := doc.annotationAt(pos); declaration != nil {
		return &Location{doc.URI, LSPRange(declaration.Name)}
	}
	path, hasPath := FilePath(doc.URI)
	binding, _ := doc.bindingAt(pos)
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
	if binding == nil {
		return w.operatorDefinition(doc, pos)
	}
	return &Location{doc.URI, LSPRange(binding.Name)}
}

func importAt(doc *Document, pos Position) *syntax.Import {
	if doc.Program != nil {
		for _, statement := range doc.Program.Body {
			if decl, ok := statement.(*syntax.Import); ok && LSPRange(decl).contains(pos) {
				return decl
			}
		}
	}
	return nil
}

func importNameAt(decl *syntax.Import, pos Position) string {
	if decl.DefaultImport != nil && LSPRange(decl.DefaultImport).contains(pos) {
		return "default"
	}
	for _, specifier := range decl.Specifiers {
		if LSPRange(specifier.Imported).contains(pos) || LSPRange(specifier.BoundName()).contains(pos) {
			return specifier.Imported.Name
		}
	}
	return ""
}

func (w Workspace) importedDefinition(path string, decl *syntax.Import, name string) *Location {
	if target, node := modulegraph.ImportedDefinition(path, decl.Path(), name, w.openProgram); node != nil {
		return &Location{URI(target), LSPRange(node)}
	}
	return nil
}

func (w Workspace) namespaceMemberDefinition(path string, doc *Document, position Position) *Location {
	if doc.Analysis == nil {
		return nil
	}
	var target *Location
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if target != nil || !LSPRange(node).contains(position) {
			return false
		}
		member, ok := node.(*syntax.Member)
		if !ok || member.Computed {
			return true
		}
		name, ok := member.Property.(*syntax.Identifier)
		if !ok || !LSPRange(name).contains(position) {
			return true
		}
		receiver, ok := member.Object.(*syntax.Identifier)
		if !ok {
			return true
		}
		if binding := doc.Analysis.Bindings[receiver]; binding != nil {
			if imported, ok := binding.Declaration.(*syntax.Import); ok &&
				(imported.NamespaceImport == binding.Name || imported.DefaultImport == binding.Name) {
				if source, declaration := modulegraph.NamespaceMemberDefinition(path, imported.Path(), name.Name, w.openProgram); declaration != nil {
					target = &Location{URI(source), LSPRange(declaration)}
				}
			}
		}
		return target == nil
	}, nil)
	return target
}
