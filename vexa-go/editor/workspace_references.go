package editor

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/analysis"
	"github.com/soywiz/vexascript/vexa-go/lexer"
	"github.com/soywiz/vexascript/vexa-go/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/syntax"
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

func (w Workspace) memberSymbolAt(doc *Document, binding *analysis.Binding) *Location {
	if target := w.memberReferenceTarget(doc, binding); target.binding != nil {
		return &Location{target.doc.URI, LSPRange(target.binding.Name)}
	}
	if binding != nil && binding.Kind == "enumMember" && binding.Name != nil {
		return &Location{doc.URI, LSPRange(binding.Name)}
	}
	if binding != nil && binding.Name != nil {
		switch binding.Declaration.(type) {
		case *syntax.PrimaryParameter, *syntax.Field:
			return &Location{doc.URI, LSPRange(binding.Name)}
		}
	}
	return nil
}

type fieldKey struct {
	name string
	span Range
}

// Exclude both quotes from edits. Identifiers inside brackets are
// expressions, so only a string literal can be a static computed key.
func staticFieldKey(node syntax.Node, computed bool) (fieldKey, bool) {
	switch key := node.(type) {
	case *syntax.Identifier:
		if !computed {
			return fieldKey{key.Name, LSPRange(key)}, true
		}
	case *syntax.Literal:
		name, ok := key.Value.(lexer.Text)
		span := LSPRange(key)
		if ok && span.Start.Line == span.End.Line && span.End.Character >= span.Start.Character+2 {
			span.Start.Character++
			span.End.Character--
			return fieldKey{name.String(), span}, true
		}
	}
	return fieldKey{}, false
}

func (d *Document) renameableMember(member *syntax.Member) (*Location, *fieldKey) {
	target := d.sourcedMember(member)
	if target == nil {
		return nil, nil
	}
	path, ok := FilePath(target.URI)
	if !ok || filepath.Ext(path) != ".vx" {
		return nil, nil
	}
	property, ok := staticFieldKey(member.Property, member.Computed)
	if !ok {
		return nil, nil
	}
	return target, &property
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
		// Local fields also own keys in explicitly typed object literals.
		if path == targetPath {
			if binding, _ := candidate.bindingAt(target.Range.Start); binding == nil {
				if group, _ := candidate.localFieldAt(target.Range.Start); group != nil {
					for _, use := range group.uses {
						locations = append(locations, Location{candidate.URI, use})
					}
					continue
				}
			}
		}
		var references []Location
		for id, binding := range candidate.Analysis.Bindings {
			if id != binding.Name && binding.Name != nil && binding.SourcePath() == targetPath &&
				LSPRange(binding.Name) == target.Range {
				references = append(references, Location{candidate.URI, LSPRange(id)})
			}
		}
		syntax.WalkNodes(candidate.Program, func(node syntax.Node) bool {
			if object, ok := node.(*syntax.Object); ok {
				candidate.contextualFieldUses(object, name, func(key fieldKey, declaration Location) {
					if declaration == target {
						references = append(references, Location{candidate.URI, key.span})
					}
				})
			}
			member, ok := node.(*syntax.Member)
			if !ok {
				return true
			}
			key, known := staticFieldKey(member.Property, member.Computed)
			if !known || key.name != name {
				return true
			}
			if file, declaration := candidate.Analysis.MemberSource(member); file == targetPath && declaration != nil &&
				LSPRange(declaration) == target.Range {
				references = append(references, Location{candidate.URI, key.span})
			}
			return true
		}, nil)
		slices.SortFunc(references, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
		locations = append(locations, slices.Compact(references)...)
	}
	return locations
}

// Cache only disk text. Resolution can depend on unsaved imports, so each
// matching document still gets the current workspace's semantic context.
const referenceSourceBudget = 8 << 20

func (w Workspace) referenceSource(path string) ([]byte, error) {
	index := w.Imports
	if index == nil || !index.Watched || len(w.Roots) == 0 {
		return os.ReadFile(path)
	}
	if source, found := index.referenceSources[path]; found {
		return source, nil
	}
	source, err := os.ReadFile(path)
	if err == nil && cap(source) <= referenceSourceBudget-index.referenceBytes && workspaceImportFile(w.Roots, path) {
		if index.referenceSources == nil {
			index.referenceSources = make(map[string][]byte)
		}
		index.referenceSources[path] = source
		index.referenceBytes += cap(source)
	}
	return source, err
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
	if source, err := w.referenceSource(path); err == nil {
		// Avoid parsing and checking unrelated files during workspace searches.
		if name != "" && !bytes.Contains(source, []byte(name)) && !bytes.Contains(source, []byte("\\u")) {
			return nil
		}
		return OpenWithImports(uri, string(source), w.openProgram)
	}
	return nil
}

// Local structural fields often have no binder symbol. Join each use to
// its exact declaration span, including nested keys in typed initializers.
func (d *Document) contextualFieldUses(object *syntax.Object, name string, add func(fieldKey, Location)) {
	for _, child := range object.Properties {
		entry, ok := child.(*syntax.ObjectEntry)
		if !ok || entry.Shorthand {
			continue
		}
		key, ok := staticFieldKey(entry.Key, entry.Computed)
		if !ok || name != "" && key.name != name {
			continue
		}
		d.contextualFieldLookups.Add(1)
		_, path, declaration := d.Analysis.ContextualProperty(object, key.name)
		if id, ok := declaration.(*syntax.Identifier); ok && id.Name == key.name && filepath.Ext(path) == ".vx" {
			add(key, Location{URI(path), LSPRange(id)})
		}
	}
}

type localFieldGroup struct {
	source      string
	exported    bool
	name        string
	declaration Range
	uses        []Range
}

func (d *Document) localFieldAt(position Position) (*localFieldGroup, Range) {
	if d.Analysis == nil || d.Program == nil {
		return nil, Range{}
	}
	// Member names are already decoded, including quoted bracket accesses.
	// Only matching keys can refer to this field. Keep resolving their owners.
	var name string
	if member := d.memberAt(position); member != nil {
		key, _ := staticFieldKey(member.Property, member.Computed)
		name = key.name
	}
	groups := make(map[Range]*localFieldGroup)
	var selected *localFieldGroup
	var span Range
	add := func(key fieldKey, declaration Range) {
		group := groups[declaration]
		if group == nil {
			group = &localFieldGroup{name: key.name, declaration: declaration}
			groups[declaration] = group
		}
		use := key.span
		if use != declaration {
			group.uses = append(group.uses, use)
		}
		if use.contains(position) {
			selected, span = group, use
		} else if declaration.contains(position) {
			selected, span = group, declaration
		}
	}
	exportedNames := make(map[string]bool)
	for _, statement := range d.Program.Body {
		if exp, ok := statement.(*syntax.Export); ok && exp.From == nil && exp.Specifiers != nil {
			for _, specifier := range *exp.Specifiers {
				exportedNames[specifier.LocalName()] = true
			}
		}
	}
	for _, statement := range d.Program.Body {
		exp, exported := statement.(*syntax.Export)
		if exported {
			statement = exp.Declaration
		}
		if owner, ok := statement.(*syntax.Interface); ok {
			for _, child := range owner.Members {
				if field, ok := child.(*syntax.InterfaceProperty); ok {
					r := LSPRange(field.Name)
					add(fieldKey{field.Name.Name, r}, r)
					groups[r].exported = exported || exportedNames[owner.Name.Name]
				}
			}
		}
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		switch n := node.(type) {
		case *syntax.Member:
			key, ok := staticFieldKey(n.Property, n.Computed)
			id, _ := n.Property.(*syntax.Identifier)
			if !ok || name != "" && key.name != name || id != nil && d.Analysis.Bindings[id] != nil {
				return true
			}
			if field := d.localInterfaceProperty(n); field != nil {
				if r := LSPRange(field.Name); groups[r] != nil {
					add(key, r)
				}
			} else if target := d.localPropertyDefinition(n); target != nil {
				add(key, target.Range)
			}
		case *syntax.Object:
			d.contextualFieldUses(n, name, func(key fieldKey, target Location) {
				if target.URI == d.URI {
					if groups[target.Range] != nil {
						add(key, target.Range)
					}
				} else if use := key.span; use.contains(position) {
					selected = &localFieldGroup{name: key.name, declaration: target.Range, source: target.URI}
					span = use
				}
			})
		case *syntax.Variable:
			if object, ok := n.Initializer.(*syntax.Object); ok && n.TypeAnnotation != nil {
				d.literalFieldUses(object, n.TypeAnnotation, nil, add)
			}
		}
		return true
	}, nil)
	if selected != nil {
		slices.SortFunc(selected.uses, func(a, b Range) int { return compare(a.Start, b.Start) })
	}
	return selected, span
}

func (d *Document) literalFieldUses(object *syntax.Object, annotation *syntax.Identifier, path []string, add func(fieldKey, Range)) {
	var owner *syntax.Interface
	if !strings.HasPrefix(annotation.Name, "{") {
		name, _, _ := strings.Cut(annotation.Name, "<")
		file, decl := d.Analysis.TypeDeclaration(name, annotation.Range.Start.Offset)
		if file == "" || URI(file) != d.URI {
			return
		}
		switch decl := decl.(type) {
		case *syntax.TypeAlias:
			annotation = decl.TargetType
		case *syntax.Interface:
			owner = decl
		default:
			return
		}
	}
	for _, child := range object.Properties {
		entry, ok := child.(*syntax.ObjectEntry)
		if !ok || entry.Shorthand {
			continue
		}
		key, ok := staticFieldKey(entry.Key, entry.Computed)
		if !ok {
			continue
		}
		next, keys := annotation, append(path, key.name)
		if owner != nil {
			next = nil
			for _, m := range owner.Members {
				if field, ok := m.(*syntax.InterfaceProperty); ok && field.Name.Name == key.name {
					next, keys = field.TypeAnnotation, nil
					break
				}
			}
		} else if location, found := d.Program.ObjectTypePropertyPath(annotation.Range, keys); found {
			add(key, FromSourceRange(location))
		}
		if nested, ok := entry.Value.(*syntax.Object); ok && next != nil {
			d.literalFieldUses(nested, next, keys, add)
		}
	}
}

func (d *Document) specialReferences(position Position, includeDeclaration bool, workspace *Workspace) ([]Location, bool) {
	if parameter, _ := d.documentationParameterAt(position); parameter != nil {
		return d.referencesTo(d.Analysis.Bindings[parameter], includeDeclaration), true
	}
	if annotation, _ := d.localAnnotationAt(position); annotation != nil {
		return d.annotationReferences(annotation, includeDeclaration), true
	}
	if binding, _ := d.bindingAt(position); binding == nil {
		if group, _ := d.localFieldAt(position); group != nil {
			uri := d.URI
			if group.source != "" {
				uri = group.source
			}
			if (group.exported || uri != d.URI) && workspace != nil {
				target := Location{uri, group.declaration}
				return workspace.memberReferences(d, target, group.name, includeDeclaration), true
			}
			locations := make([]Location, 0, len(group.uses)+1)
			if includeDeclaration {
				locations = append(locations, Location{uri, group.declaration})
			}
			for _, use := range group.uses {
				locations = append(locations, Location{d.URI, use})
			}
			return locations, true
		}
	}
	return nil, false
}

func (w Workspace) References(doc *Document, position Position, includeDeclaration bool) []Location {
	if references, found := doc.specialReferences(position, includeDeclaration, &w); found {
		return references
	}
	binding, identifier := doc.bindingAt(position)
	if target := w.memberSymbolAt(doc, binding); target != nil {
		return w.memberReferences(doc, *target, identifier.Name, includeDeclaration)
	}
	member := doc.memberAt(position)
	if target := doc.sourcedMember(member); target != nil {
		property, _ := staticFieldKey(member.Property, member.Computed)
		return w.memberReferences(doc, *target, property.name, includeDeclaration)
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
	if references, found := doc.specialReferences(position, true, &w); found {
		return workspaceRenameEdit(references, newName), nil
	}
	binding, identifier := doc.bindingAt(position)
	if target := w.memberSymbolAt(doc, binding); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, identifier.Name, true), newName), nil
	}
	if target, property := doc.renameableMember(doc.memberAt(position)); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, property.name, true), newName), nil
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
