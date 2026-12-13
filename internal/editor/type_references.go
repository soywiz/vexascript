package editor

import (
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

func (target *typeNavigation) renameable() bool {
	path, file := FilePath(target.location.URI)
	return !file || filepath.Ext(path) == ".vx"
}

func (w Workspace) typeReferences(doc *Document, target *typeNavigation, includeDeclaration bool) []Location {
	locations := make([]Location, 0)
	path, file := FilePath(target.location.URI)
	_, parameter := target.declaration.(*syntax.TypeParameter)
	if !file || parameter {
		return doc.typeReferences(target, includeDeclaration)
	}
	roots := w.Roots
	if len(roots) == 0 {
		dir := filepath.Dir(path)
		if dir == filepath.Dir(dir) {
			return doc.typeReferences(target, includeDeclaration)
		}
		roots = []string{dir}
	}
	files := workspaceSources(roots)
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
		if candidate := w.referenceDocument(doc, file); candidate != nil {
			locations = append(locations, candidate.typeReferences(target, includeDeclaration)...)
		}
	}
	return locations
}

func (d *Document) typeReferences(target *typeNavigation, includeDeclaration bool) []Location {
	locations := make([]Location, 0)
	if d.Analysis == nil || d.Program == nil {
		return locations
	}
	if target.location.URI == d.URI {
		binding, _ := d.bindingAt(target.location.Range.Start)
		if binding != nil && LSPRange(binding.Name) == target.location.Range {
			locations = append(locations, d.referencesTo(binding, includeDeclaration)...)
		} else if includeDeclaration {
			locations = append(locations, target.location)
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if imported, ok := node.(*syntax.Import); ok {
			for _, specifier := range imported.Specifiers {
				if specifier.Local == nil && specifier.Imported.Name == target.name {
					name := specifier.Imported
					if origin := d.typeNavigationFor(name.Name, name.Range, false); origin != nil && origin.location == target.location {
						binding := d.Analysis.Bindings[name]
						locations = append(locations, d.referencesTo(binding, includeDeclaration)...)
					}
				}
			}
		}
		for _, annotation := range typeAnnotations(node) {
			if annotation == nil || !analysis.HasNamedTypeReference(annotation, target.name) {
				continue
			}
			for _, token := range d.Program.TypeIdentifiers(annotation.Range) {
				if token.Value.String() == target.name {
					if origin := d.typeNavigationFor(target.name, token.Range, false); origin != nil && origin.location == target.location {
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
