package editor

import (
	"fmt"
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
)

// Workspace reads VexaScript source from the requested roots and prefers editor
// snapshots when the client has newer text for an open document.
type Workspace struct {
	Roots        []string
	OpenDocument func(uri string) *Document
}

type referenceTarget struct {
	doc     *Document
	path    string
	binding *analysis.Binding
}

func (w Workspace) document(path string) *Document {
	if w.OpenDocument != nil {
		if document := w.OpenDocument(URI(path)); document != nil {
			return document
		}
	}
	document, _ := FromDisk(path)
	return document
}

func (d *Document) topLevelBinding(name string) *analysis.Binding {
	if d == nil || d.Analysis == nil {
		return nil
	}
	for _, symbol := range d.Symbols() {
		if symbol.Name == name {
			binding, _ := d.bindingAt(symbol.SelectionRange.Start)
			return binding
		}
	}
	return nil
}

func namedImport(binding *analysis.Binding) (*syntax.Import, *syntax.ImportBinding) {
	if binding != nil {
		if decl, ok := binding.Declaration.(*syntax.Import); ok {
			for _, specifier := range decl.Specifiers {
				if specifier.BoundName() == binding.Name {
					return decl, specifier
				}
			}
		}
	}
	return nil, nil
}

func (w Workspace) referenceTarget(doc *Document, binding *analysis.Binding) referenceTarget {
	path, ok := FilePath(doc.URI)
	if binding == nil || !ok {
		return referenceTarget{}
	}
	if decl, specifier := namedImport(binding); decl != nil {
		if target, err := modulegraph.Resolve(path, decl.Path()); err == nil && filepath.Ext(target) == ".vx" {
			owner := w.document(target)
			if definition := owner.topLevelBinding(specifier.Imported.Name); definition != nil {
				return referenceTarget{owner, target, definition}
			}
		}
	}
	if doc.topLevelBinding(binding.Name.Name) == binding {
		return referenceTarget{doc, path, binding}
	}
	return referenceTarget{}
}

func (d *Document) specialReferences(position Position, includeDeclaration bool) ([]Location, bool) {
	if parameter, _ := d.documentationParameterAt(position); parameter != nil {
		return d.referencesTo(d.Analysis.Bindings[parameter], includeDeclaration), true
	}
	if annotation, _ := d.localAnnotationAt(position); annotation != nil {
		return d.annotationReferences(annotation, includeDeclaration), true
	}
	return nil, false
}

func (w Workspace) References(doc *Document, position Position, includeDeclaration bool) []Location {
	if references, found := doc.specialReferences(position, includeDeclaration); found {
		return references
	}
	binding, _ := doc.bindingAt(position)
	return w.referencesTo(doc, binding, w.referenceTarget(doc, binding), includeDeclaration)
}

func (w Workspace) referencesTo(doc *Document, binding *analysis.Binding, target referenceTarget, includeDeclaration bool) []Location {
	if target.binding == nil {
		return doc.referencesTo(binding, includeDeclaration)
	}
	roots := w.Roots
	if len(roots) == 0 {
		dir := filepath.Dir(target.path)
		if dir == filepath.Dir(dir) {
			return doc.referencesTo(binding, includeDeclaration)
		}
		roots = []string{dir}
	}
	locations := make([]Location, 0)
	seen := make(map[string]bool)
	for _, path := range workspaceSources(roots) {
		if seen[path] {
			continue
		}
		seen[path] = true
		if path == target.path {
			locations = append(locations, target.doc.referencesTo(target.binding, includeDeclaration)...)
			continue
		}
		candidate := w.document(path)
		if candidate == nil || candidate.Analysis == nil {
			continue
		}
		for _, statement := range candidate.Program.Body {
			decl, ok := statement.(*syntax.Import)
			if !ok {
				continue
			}
			source, err := modulegraph.Resolve(path, decl.Path())
			if err != nil || source != target.path {
				continue
			}
			for _, specifier := range decl.Specifiers {
				if specifier.Local == nil && specifier.Imported.Name == target.binding.Name.Name {
					bound := candidate.Analysis.Bindings[specifier.Imported]
					locations = append(locations, candidate.referencesTo(bound, includeDeclaration)...)
				}
			}
		}
	}
	if !seen[target.path] && len(locations) == 0 {
		return doc.referencesTo(binding, includeDeclaration)
	}
	return locations
}

func (w Workspace) Rename(doc *Document, position Position, newName string) (*WorkspaceEdit, error) {
	tokens, err := lexer.Tokenize(newName, lexer.Options{})
	if err != nil || len(tokens) != 2 || tokens[0].Kind != lexer.Identifier || tokens[0].Value.String() != newName {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if _, err := syntax.Parse("let "+newName+" = 0", lexer.Options{}); err != nil {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if references, found := doc.specialReferences(position, true); found {
		return workspaceRenameEdit(references, newName), nil
	}
	binding, _ := doc.bindingAt(position)
	target := w.referenceTarget(doc, binding)
	if _, specifier := namedImport(binding); target.binding == nil && specifier != nil && specifier.Local == nil {
		return nil, fmt.Errorf("Cannot rename %q without its source declaration", specifier.Imported.Name)
	}
	references := w.referencesTo(doc, binding, target, true)
	if target.binding != nil && !slices.Contains(references, Location{target.doc.URI, LSPRange(target.binding.Name)}) {
		return nil, nil
	}
	return workspaceRenameEdit(references, newName), nil
}

func workspaceRenameEdit(references []Location, newName string) *WorkspaceEdit {
	if len(references) == 0 {
		return nil
	}
	edit := &WorkspaceEdit{Changes: make(map[string][]Edit)}
	for _, ref := range references {
		if _, present := edit.Changes[ref.URI]; !present {
			edit.Order = append(edit.Order, ref.URI)
		}
		edit.Changes[ref.URI] = append(edit.Changes[ref.URI], Edit{Range: ref.Range, NewText: newName})
	}
	return edit
}
