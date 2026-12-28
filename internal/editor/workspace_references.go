package editor

import (
	"bytes"
	"fmt"
	"os"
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
	Imports      *ImportIndex
	OpenURIs     []string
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

// The imported spelling in "import { total as num }" has no local
// binding. The alias and its uses belong to the importing document.
func importedAliasAt(doc *Document, pos Position) *syntax.ImportBinding {
	if decl := importAt(doc, pos); decl != nil {
		for _, spec := range decl.Specifiers {
			if spec.Local != nil && LSPRange(spec.Imported).contains(pos) {
				return spec
			}
		}
	}
	return nil
}

func (w Workspace) referenceTarget(doc *Document, binding *analysis.Binding, pos Position) referenceTarget {
	path, ok := FilePath(doc.URI)
	if !ok {
		return referenceTarget{}
	}
	decl, specifier := namedImport(binding)
	if public := importedAliasAt(doc, pos); public != nil {
		decl, specifier = importAt(doc, pos), public
	} else if binding == nil || specifier != nil && specifier.Local != nil {
		return referenceTarget{}
	}
	if decl != nil {
		if target := modulegraph.ModuleSource(path, decl.Path(), w.openProgram); filepath.Ext(target) == ".vx" {
			owner := w.document(target)
			if definition := owner.topLevelBinding(specifier.Imported.Name); definition != nil {
				return referenceTarget{owner, target, definition}
			}
		}
		return referenceTarget{}
	}
	if doc.topLevelBinding(binding.Name.Name) == binding {
		return referenceTarget{doc, path, binding}
	}
	return referenceTarget{}
}

func (w Workspace) memberReferenceTarget(doc *Document, binding *analysis.Binding) referenceTarget {
	if binding == nil {
		return referenceTarget{}
	}
	switch binding.Declaration.(type) {
	case *syntax.PrimaryParameter, *syntax.Field:
	default:
		return referenceTarget{}
	}
	path := binding.SourcePath()
	current, _ := FilePath(doc.URI)
	if path == "" || current == path {
		return referenceTarget{}
	}
	owner := w.document(path)
	if owner != nil {
		if definition, _ := owner.bindingAt(LSPRange(binding.Name).Start); definition != nil {
			return referenceTarget{owner, path, definition}
		}
	}
	return referenceTarget{}
}

func (w Workspace) memberSymbolAt(doc *Document, binding *analysis.Binding, identifier *syntax.Identifier) *Location {
	if target := w.memberReferenceTarget(doc, binding); target.binding != nil {
		return &Location{target.doc.URI, LSPRange(target.binding.Name)}
	}
	if binding != nil && binding.Kind == "enumMember" && binding.Name != nil {
		return &Location{doc.URI, LSPRange(binding.Name)}
	}
	if binding != nil && identifier == binding.Name {
		switch binding.Declaration.(type) {
		case *syntax.PrimaryParameter, *syntax.Field:
			return &Location{doc.URI, LSPRange(identifier)}
		}
	}
	return nil
}

func (d *Document) renameableMember(member *syntax.Member) (*Location, *syntax.Identifier) {
	target := d.sourcedMember(member)
	if target == nil {
		return nil, nil
	}
	path, ok := FilePath(target.URI)
	if !ok || filepath.Ext(path) != ".vx" {
		return nil, nil
	}
	property, ok := member.Property.(*syntax.Identifier)
	if !ok {
		return nil, nil
	}
	return target, property
}

func (w Workspace) memberReferences(doc *Document, target Location, name string, includeDeclaration bool) []Location {
	targetPath, _ := FilePath(target.URI)
	roots := w.Roots
	if len(roots) == 0 {
		roots = []string{filepath.Dir(targetPath)}
	}
	locations := make([]Location, 0)
	if includeDeclaration {
		locations = append(locations, target)
	}
	files := w.workspaceFiles(roots)
	if current, ok := FilePath(doc.URI); ok && !slices.Contains(files, current) {
		files = append(files, current)
	}
	seen := make(map[string]bool)
	for _, path := range files {
		if seen[path] {
			continue
		}
		seen[path] = true
		candidate := w.referenceDocument(doc, path, name)
		if candidate == nil || candidate.Analysis == nil {
			continue
		}
		var references []Location
		for id, binding := range candidate.Analysis.Bindings {
			if id != binding.Name && binding.Name != nil && binding.SourcePath() == targetPath &&
				LSPRange(binding.Name) == target.Range {
				references = append(references, Location{candidate.URI, LSPRange(id)})
			}
		}
		syntax.WalkNodes(candidate.Program, func(node syntax.Node) bool {
			member, ok := node.(*syntax.Member)
			if !ok || member.Computed {
				return true
			}
			if file, declaration := candidate.Analysis.MemberSource(member); file == targetPath && declaration != nil &&
				LSPRange(declaration) == target.Range {
				references = append(references, Location{candidate.URI, LSPRange(member.Property)})
			}
			return true
		}, nil)
		slices.SortFunc(references, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
		locations = append(locations, slices.Compact(references)...)
	}
	return locations
}

func (w Workspace) referenceDocument(doc *Document, path, name string) *Document {
	uri := URI(path)
	if uri == doc.URI {
		return doc
	}
	if w.OpenDocument != nil {
		if candidate := w.OpenDocument(uri); candidate != nil {
			return candidate
		}
	}
	if source, err := os.ReadFile(path); err == nil {
		// Avoid parsing and checking unrelated files during workspace searches.
		if name != "" && !bytes.Contains(source, []byte(name)) && !bytes.Contains(source, []byte("\\u")) {
			return nil
		}
		return OpenWithImports(uri, string(source), w.openProgram)
	}
	return nil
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
	binding, identifier := doc.bindingAt(position)
	if target := w.memberSymbolAt(doc, binding, identifier); target != nil {
		return w.memberReferences(doc, *target, identifier.Name, includeDeclaration)
	}
	member := doc.memberAt(position)
	if target := doc.sourcedMember(member); target != nil {
		property, _ := member.Property.(*syntax.Identifier)
		name := ""
		if property != nil {
			name = property.Name
		}
		return w.memberReferences(doc, *target, name, includeDeclaration)
	}
	if target, local := doc.referenceTypeAt(position, binding); target != nil {
		return w.typeReferences(doc, typeReferenceQuery{typeNavigation: target, includeDeclaration: includeDeclaration, localAlias: local})
	}
	return w.referencesTo(doc, binding, w.referenceTarget(doc, binding, position), includeDeclaration, false)
}

func (w Workspace) referencesTo(doc *Document, binding *analysis.Binding, target referenceTarget, includeDeclaration, rename bool) []Location {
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
	for _, path := range w.workspaceFiles(roots) {
		if seen[path] {
			continue
		}
		seen[path] = true
		if path == target.path {
			locations = append(locations, target.doc.referencesTo(target.binding, includeDeclaration)...)
			continue
		}
		candidate := w.referenceDocument(doc, path, target.binding.Name.Name)
		if candidate == nil || candidate.Analysis == nil {
			continue
		}
		for _, statement := range candidate.Program.Body {
			decl, ok := statement.(*syntax.Import)
			if !ok {
				continue
			}
			for _, specifier := range decl.Specifiers {
				if specifier.Imported.Name != target.binding.Name.Name {
					continue
				}
				if modulegraph.ModuleSource(path, decl.Path(), w.openProgram) != target.path {
					break
				}
				if specifier.Local != nil {
					locations = append(locations, Location{candidate.URI, LSPRange(specifier.Imported)})
					if rename {
						continue
					}
				}
				bound := candidate.Analysis.Bindings[specifier.BoundName()]
				locations = append(locations, candidate.referencesTo(bound, includeDeclaration)...)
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
	binding, identifier := doc.bindingAt(position)
	if target := w.memberSymbolAt(doc, binding, identifier); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, identifier.Name, true), newName), nil
	}
	if target, property := doc.renameableMember(doc.memberAt(position)); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, property.Name, true), newName), nil
	}
	if target, local := doc.referenceTypeAt(position, binding); target != nil && (local || target.renameable()) {
		query := typeReferenceQuery{typeNavigation: target, includeDeclaration: true, rename: true, localAlias: local}
		return workspaceRenameEdit(w.typeReferences(doc, query), newName), nil
	}
	target := w.referenceTarget(doc, binding, position)
	if _, specifier := namedImport(binding); target.binding == nil && specifier != nil && specifier.Local == nil {
		return nil, fmt.Errorf("Cannot rename %q without its source declaration", specifier.Imported.Name)
	}
	references := w.referencesTo(doc, binding, target, true, true)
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
