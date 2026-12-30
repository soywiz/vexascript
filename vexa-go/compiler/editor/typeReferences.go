package editor

import (
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (target *typeNavigation) renameable() bool {
	path, file := FilePath(target.location.URI)
	return !file || filepath.Ext(path) == ".vx"
}

// A type import has two possible targets. The exported spelling follows
// the declaration. Its local name owns both value uses and type annotations.
func (d *Document) referenceTypeAt(pos Position, binding *analysis.Binding) (*typeNavigation, bool) {
	if d.Analysis == nil {
		return nil, false
	}
	if public := importedAliasAt(d, pos); public != nil {
		target := d.typeNavigationFor(public.Local.Name, public.Local.Range, false)
		if target != nil {
			target.name = public.Imported.Name
		}
		return target, false
	}
	if _, spec := namedImport(binding); spec != nil && spec.Local != nil {
		return d.typeNavigationFor(spec.Local.Name, spec.Local.Range, false), true
	}
	target := d.typeSymbolAt(pos, binding)
	if target != nil && target.location.URI != d.URI {
		for _, statement := range d.Program.Body {
			if decl, ok := statement.(*syntax.Import); ok {
				for _, spec := range decl.Specifiers {
					if spec.Local != nil && spec.Local.Name == target.name {
						return target, true
					}
				}
			}
		}
	}
	return target, false
}

type typeReferenceQuery struct {
	*typeNavigation
	includeDeclaration bool
	rename             bool
	localAlias         bool
}

func (w Workspace) typeReferences(doc *Document, target typeReferenceQuery) []Location {
	path, file := FilePath(target.location.URI)
	_, parameter := target.declaration.(*syntax.TypeParameter)
	if target.localAlias || !file || parameter {
		return doc.typeReferences(target)
	}
	roots := w.Roots
	if len(roots) == 0 {
		dir := filepath.Dir(path)
		if dir == filepath.Dir(dir) {
			return doc.typeReferences(target)
		}
		roots = []string{dir}
	}
	locations := make([]Location, 0)
	files := w.workspaceFiles(roots)
	if !slices.Contains(files, path) {
		files = append(files, path)
	}
	if current, ok := FilePath(doc.URI); ok && !slices.Contains(files, current) {
		files = append(files, current)
	}
	seen := make(map[string]bool)
	for _, file := range files {
		if seen[file] {
			continue
		}
		seen[file] = true
		if candidate := w.referenceDocument(doc, file, target.name, true); candidate != nil {
			locations = append(locations, candidate.typeReferences(target)...)
		}
	}
	return locations
}

func (d *Document) typeReferences(target typeReferenceQuery) []Location {
	locations := make([]Location, 0)
	if d.Analysis == nil || d.Program == nil {
		return locations
	}
	if target.location.URI == d.URI {
		binding, _ := d.bindingAt(target.location.Range.Start)
		if binding != nil && LSPRange(binding.Name) == target.location.Range {
			locations = append(locations, d.referencesTo(binding, target.includeDeclaration)...)
		} else if target.includeDeclaration {
			locations = append(locations, target.location)
		}
	}
	names := []string{target.name}
	for _, statement := range d.Program.Body {
		imported, ok := statement.(*syntax.Import)
		if !ok {
			continue
		}
		for _, spec := range imported.Specifiers {
			name := spec.BoundName()
			if target.localAlias {
				if spec.Local == nil || name.Name != target.name {
					continue
				}
			} else if spec.Imported.Name != target.name {
				continue
			}
			origin := d.typeNavigationFor(name.Name, name.Range, false)
			if origin == nil || origin.location != target.location {
				continue
			}
			if spec.Local != nil && !target.localAlias {
				locations = append(locations, Location{d.URI, LSPRange(spec.Imported)})
				if target.rename {
					continue
				}
				names = append(names, name.Name)
			}
			locations = append(locations, d.referencesTo(d.Analysis.Bindings[name], target.includeDeclaration)...)
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		for _, annotation := range typeAnnotations(node) {
			if annotation == nil || !slices.ContainsFunc(names, func(name string) bool { return analysis.HasNamedTypeReference(annotation, name) }) {
				continue
			}
			for _, token := range d.Program.TypeIdentifiers(annotation.Range) {
				if name := token.Value.String(); slices.Contains(names, name) {
					if origin := d.typeNavigationFor(name, token.Range, false); origin != nil && origin.location == target.location {
						locations = append(locations, Location{d.URI, origin.span})
					}
				}
			}
		}
		return true
	}, nil)
	slices.SortFunc(locations, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
	return slices.Compact(locations)
}
