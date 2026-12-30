package editor

import (
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) bindingAt(p Position) (*analysis.Binding, *syntax.Identifier) {
	if d.Analysis == nil {
		return nil, nil
	}
	var selected *syntax.Identifier
	for id, binding := range d.Analysis.Bindings {
		if binding.Name != nil && LSPRange(id).contains(p) && (selected == nil || id.Range.Start.Offset > selected.Range.Start.Offset) {
			selected = id
		}
	}
	return d.Analysis.Bindings[selected], selected
}

type RenamePreparation struct {
	Range       Range  `json:"range"`
	Placeholder string `json:"placeholder"`
}

func (d *Document) PrepareRename(position Position) *RenamePreparation {
	if spec := importedAliasAt(d, position); spec != nil {
		return &RenamePreparation{Range: LSPRange(spec.Imported), Placeholder: spec.Imported.Name}
	}
	member := d.memberAt(position)
	if _, property := d.memberReference(member, true); property != nil {
		ext, extension := d.Analysis.MemberExtension(member)
		if _, method := ext.Declaration.(*syntax.Function); !extension || method {
			return &RenamePreparation{Range: property.span, Placeholder: property.name}
		}
	}
	if parameter, location := d.documentationParameterAt(position); parameter != nil {
		return &RenamePreparation{Range: location, Placeholder: parameter.Name}
	}
	if annotation, name := d.localAnnotationAt(position); annotation != nil {
		return &RenamePreparation{Range: LSPRange(name), Placeholder: annotation.Name.Name}
	}
	binding, identifier := d.bindingAt(position)
	if binding == nil {
		if ext := d.declaredExtensionAt(position); ext != nil {
			if _, method := ext.Declaration.(*syntax.Function); method {
				id := ext.NameIdentifier()
				return &RenamePreparation{Range: LSPRange(id), Placeholder: id.Name}
			}
		}
		if group, span := d.localFieldAt(position); group != nil {
			return &RenamePreparation{Range: span, Placeholder: group.name}
		}
		if target := d.typeSymbolAt(position, binding); target != nil && target.renameable() {
			return &RenamePreparation{Range: target.span, Placeholder: target.name}
		}
	}
	if binding == nil {
		return nil
	}
	if path, ok := FilePath(d.URI); ok {
		if source := binding.SourcePath(); source != "" && source != path {
			_, field := binding.Declaration.(*syntax.Field)
			_, parameter := binding.Declaration.(*syntax.PrimaryParameter)
			_, method := binding.Declaration.(*syntax.Function)
			if filepath.Ext(source) == ".vx" && (field || parameter || method && binding.Kind == "implicitExtension") {
				return &RenamePreparation{Range: LSPRange(identifier), Placeholder: identifier.Name}
			}
			return nil
		}
	}
	return &RenamePreparation{Range: LSPRange(identifier), Placeholder: binding.Name.Name}
}

func (d *Document) References(p Position, includeDeclaration bool) []Location {
	target, _ := d.bindingAt(p)
	if references, found := d.specialReferences(p, target, includeDeclaration, nil); found {
		return references
	}
	return d.referencesTo(target, includeDeclaration)
}

// Document highlights and linked edits can only address the current file.
func (d *Document) collectReferenceRanges(position Position) []Range {
	if d == nil || d.Analysis == nil {
		return nil
	}
	references := d.References(position, true)
	ranges := make([]Range, 0, len(references))
	for _, reference := range references {
		if reference.URI == d.URI {
			ranges = append(ranges, reference.Range)
		}
	}
	return ranges
}

func (d *Document) referencesTo(target *analysis.Binding, includeDeclaration bool) []Location {
	locations := make([]Location, 0)
	if target == nil {
		return locations
	}
	for id, binding := range d.Analysis.Bindings {
		if binding == target && (includeDeclaration || id != binding.Name) {
			locations = append(locations, Location{d.URI, LSPRange(id)})
		}
	}
	slices.SortFunc(locations, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
	if target.Kind == "parameter" {
		for _, span := range d.documentationParameterReferences(target.Name) {
			locations = append(locations, Location{d.URI, span})
		}
	}
	return locations
}
