package editor

import (
	"bytes"
	"fmt"
	"iter"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
	alias   *syntax.Identifier
	typ     *typeNavigation
}

func (t referenceTarget) identifier() *syntax.Identifier {
	if t.binding != nil {
		return t.binding.Name
	}
	if t.typ != nil {
		return typeDeclarationName(t.typ.declaration)
	}
	return t.alias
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
		source := modulegraph.LocalExportSource(path, decl.Path(), specifier.Imported.Name, true, w.openProgram)
		if source.Name != nil {
			if source.PublicAlias {
				return referenceTarget{path: source.Path, alias: source.Name}
			}
			owner := w.document(source.Path)
			if definition := owner.topLevelBinding(source.Name.Name); definition != nil {
				return referenceTarget{doc: owner, path: source.Path, binding: definition}
			}
		}
		return referenceTarget{}
	}
	if doc.topLevelBinding(binding.Name.Name) == binding {
		return referenceTarget{doc: doc, path: path, binding: binding}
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
			return referenceTarget{doc: owner, path: path, binding: definition}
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

func (d *Document) memberReference(member *syntax.Member, rename bool) (*Location, *fieldKey) {
	target := d.sourcedMember(member)
	if target == nil {
		return nil, nil
	}
	if rename {
		if path, ok := FilePath(target.URI); !ok || filepath.Ext(path) != ".vx" {
			return nil, nil
		}
	}
	property, ok := staticFieldKey(member.Property, member.Computed)
	if !ok {
		return nil, nil
	}
	return target, &property
}

// A receiver block binds its own implicit member. Follow it back to the
// extension declaration, just as an explicit member access does.
func (d *Document) extensionAt(pos Position, binding *analysis.Binding) (*Location, string) {
	if d.Analysis == nil {
		return nil, ""
	}
	if binding != nil && binding.Kind == "implicitExtension" && binding.Name != nil {
		return &Location{URI(binding.SourcePath()), LSPRange(binding.Name)}, binding.Name.Name
	}
	if _, spec := namedImport(binding); spec != nil && spec.Local == nil && LSPRange(spec.Imported).contains(pos) {
		for _, ext := range d.Analysis.ImportedExtensions[spec.Imported.Name] {
			if id := ext.NameIdentifier(); id != nil {
				return &Location{URI(ext.SourcePath()), LSPRange(id)}, id.Name
			}
		}
	}
	if ext := d.declaredExtensionAt(pos); ext != nil {
		id := ext.NameIdentifier()
		return &Location{d.URI, LSPRange(id)}, id.Name
	}
	return nil, ""
}

func (d *Document) declaredExtensionAt(pos Position) *analysis.Extension {
	if d.Analysis == nil {
		return nil
	}
	for _, extensions := range d.Analysis.ExportedExtensions {
		for _, ext := range extensions {
			if id := ext.NameIdentifier(); id != nil && LSPRange(id).contains(pos) {
				return ext
			}
		}
	}
	return nil
}

const closedAnalysisLimit = 4

type closedReference struct {
	path string
	doc  *Document
}

func (index *ImportIndex) invalidateReferences(path string, checkListing bool, closed *Document) {
	if len(index.closedReferences) > 0 {
		affected := index.references.Reachable(path)
		index.closedReferences = slices.DeleteFunc(index.closedReferences, func(entry closedReference) bool {
			return affected[entry.path]
		})
	}
	if closed != nil {
		index.rememberReference(path, closed)
	}
	index.references.Invalidate(path, checkListing)
}

func (index *ImportIndex) rememberReference(path string, doc *Document) {
	if doc.Analysis == nil || !index.references.CanReuseAnalysis(path) {
		return
	}
	if len(index.closedReferences) == closedAnalysisLimit {
		index.closedReferences = slices.Delete(index.closedReferences, 0, 1)
	}
	index.closedReferences = append(index.closedReferences, closedReference{path, doc})
}

func (w Workspace) watchedReferences() bool {
	return w.Imports != nil && w.Imports.Watched && len(w.Roots) > 0 && (w.OpenURIs != nil || w.OpenDocument == nil)
}

func (d *Document) analyzedForReferences(w Workspace, owner *Document) *Document {
	// A pending completion may still own the parse-only snapshot.
	candidate := &Document{URI: d.URI, Source: d.Source, Program: d.Program, ParseError: d.ParseError}
	candidate.AnalyzeWithDeclarations(nil, func(path string) (*syntax.Program, bool) {
		if program, open := w.openProgram(path); open {
			return program, true
		}
		program := owner.declarations.CachedDeclaration(path)
		return program, program != nil
	})
	if w.watchedReferences() {
		index := w.Imports
		index.referenceAnalysisBuilds++
		path, ok := FilePath(d.URI)
		if ok && w.openReference(nil, path) == nil {
			if file := index.referenceSources[path]; file != nil && string(file.source) == d.Source {
				index.rememberReference(path, candidate)
			}
		}
	}
	return candidate
}

// Disk snapshots have a separate byte budget. An open document always wins.
type referenceFile struct {
	source []byte
}

// Watched clients enumerate open buffers. Ad hoc callers with only a lookup
// callback cannot report which snapshots changed, so use a request-local graph.
func (w Workspace) referenceIndex() *analysis.ReferenceIndex {
	if !w.watchedReferences() {
		return &analysis.ReferenceIndex{}
	}
	return &w.Imports.references
}

type referenceInput struct {
	source  string
	imports []string
}

// Existing buffers already have syntax. On disk, collect possible static
// imports and re-exports from the same tokens the parser would consume.
func referenceImports(source string, program *syntax.Program) []string {
	var imports []string
	if program != nil {
		for _, node := range program.Body {
			switch decl := node.(type) {
			case *syntax.Import:
				imports = append(imports, decl.Path())
			case *syntax.Export:
				if decl.From != nil {
					imports = append(imports, decl.Path())
				}
			}
		}
	} else if strings.Contains(source, "import") || strings.Contains(source, "export") && strings.Contains(source, "from") {
		tokens, _ := lexer.TokenizeBuffer(source, lexer.Options{JSX: true})
		for i := 1; i < tokens.Len(); i++ {
			if tokens.KindAt(i) == lexer.String && tokens.KindAt(i-1) == lexer.Identifier {
				if word := tokens.TextAt(i - 1).String(); word == "from" || word == "import" {
					imports = append(imports, tokens.TextAt(i).String())
				}
			}
		}
	}
	return imports
}

// Only disk reads and tokenization run in parallel. Workspace callbacks, the shared
// resolver and publication of index entries stay on the request goroutine.
func (w Workspace) referenceBatch(doc *Document, paths []string) []*referenceInput {
	docs := make([]*referenceInput, len(paths))
	files := make([]*referenceFile, len(paths))
	for i, path := range paths {
		if open := w.openReference(doc, path); open != nil {
			docs[i] = &referenceInput{open.Source, referenceImports(open.Source, open.Program)}
		}
	}
	readWorkspaceBatch(len(paths), func(i int) {
		if docs[i] != nil {
			return
		}
		path := paths[i]
		file, err := w.diskReference(path)
		if err != nil {
			return
		}
		files[i] = file
		source := string(file.source)
		docs[i] = &referenceInput{source, referenceImports(source, nil)}
	})
	for i, file := range files {
		w.cacheReference(paths[i], file)
	}
	return docs
}

func (w Workspace) refreshReferences(doc *Document, index *analysis.ReferenceIndex, paths []string) {
	var imports map[string]bool
	resolve := modulegraph.LocalModuleResolver(func(path string) (*syntax.Program, bool) {
		// Record missing .vx probes too, so newly opened modules immediately
		// connect to their existing importers.
		if filepath.Ext(path) == ".vx" && !imports[path] {
			imports[path] = false
		}
		return w.openProgram(path)
	})
	for batch := range slices.Chunk(paths, 64) {
		for i, d := range w.referenceBatch(doc, batch) {
			if d == nil {
				continue
			}
			path := batch[i]
			imports = make(map[string]bool)
			for _, from := range d.imports {
				if target := resolve(path, from); filepath.Ext(target) == ".vx" {
					imports[target] = true
				}
			}
			index.Replace(path, d.source, imports)
		}
	}
}

func (w Workspace) referencePrograms(doc *Document, targetPath, name string) iter.Seq2[string, *Document] {
	roots := w.Roots
	if len(roots) == 0 {
		roots = []string{filepath.Dir(targetPath)}
	}
	index := w.referenceIndex()
	if pending := index.Pending(func() []string { return w.workspaceFiles(roots) }); len(pending) > 0 {
		w.refreshReferences(doc, index, pending)
	}
	files := index.Candidates(targetPath, name)
	if filepath.Ext(targetPath) == ".vx" && !slices.Contains(files, targetPath) {
		files = append(files, targetPath)
	}
	if current, ok := FilePath(doc.URI); ok && !slices.Contains(files, current) {
		files = append(files, current)
	}
	return func(yield func(string, *Document) bool) {
		for _, path := range files {
			if candidate := w.referenceDocument(doc, path, ""); candidate != nil && candidate.Program != nil && !yield(path, candidate) {
				return
			}
		}
	}
}

func (w Workspace) memberReferences(doc *Document, target Location, name string, includeDeclaration, extension bool) []Location {
	targetPath, _ := FilePath(target.URI)
	locations := make([]Location, 0)
	if includeDeclaration {
		locations = append(locations, target)
	}
	for path, candidate := range w.referencePrograms(doc, targetPath, name) {
		var references []Location
		if extension && path != targetPath {
			for _, spec := range w.matchingReexports(candidate, path, targetPath, name, true) {
				locations = append(locations, Location{candidate.URI, LSPRange(spec.LocalIdentifier())})
			}
			// Only importers of this extension need a full semantic session.
			imports := w.matchingImports(candidate, path, targetPath, name, true)
			if len(imports) == 0 {
				continue
			}
			if includeDeclaration {
				for _, spec := range imports {
					references = append(references, Location{candidate.URI, LSPRange(spec.Imported)})
				}
			}
		}
		if candidate.Analysis == nil {
			candidate = candidate.analyzedForReferences(w, doc)
		}
		if candidate.Analysis == nil {
			continue
		}
		// Local fields also own keys in explicitly typed object literals.
		if !extension && path == targetPath {
			if binding, _ := candidate.bindingAt(target.Range.Start); binding == nil {
				if group, _ := candidate.localFieldAt(target.Range.Start); group != nil {
					for _, use := range group.uses {
						locations = append(locations, Location{candidate.URI, use})
					}
					continue
				}
			}
		}
		for id, binding := range candidate.Analysis.Bindings {
			if id != binding.Name && binding.Name != nil && binding.SourcePath() == targetPath &&
				LSPRange(binding.Name) == target.Range {
				references = append(references, Location{candidate.URI, LSPRange(id)})
			}
		}
		syntax.WalkNodes(candidate.Program, func(node syntax.Node) bool {
			if object, ok := node.(*syntax.Object); ok && !extension {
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
	if extension {
		uses := locations
		if includeDeclaration {
			uses = locations[1:]
		}
		slices.SortStableFunc(uses, func(a, b Location) int { return strings.Compare(a.URI, b.URI) })
	}
	return locations
}

func (w Workspace) matchesExport(path, from, targetPath, name string) bool {
	if modulegraph.ModuleSource(path, from, w.openProgram) == targetPath {
		return true
	}
	return modulegraph.LocalExportSource(path, from, name, true, w.openProgram).Path == targetPath
}

func (w Workspace) matchingReexports(doc *Document, path, targetPath, name string, runtimeOnly bool) []*syntax.ExportBinding {
	var matches []*syntax.ExportBinding
	for from, spec := range doc.namedReexports(runtimeOnly) {
		if spec.LocalName() == name && w.matchesExport(path, from, targetPath, name) {
			matches = append(matches, spec)
		}
	}
	return matches
}

func (w Workspace) matchingImports(doc *Document, path, targetPath, name string, runtimeOnly bool) []*syntax.ImportBinding {
	var matches []*syntax.ImportBinding
	for _, statement := range doc.Program.Body {
		decl, ok := statement.(*syntax.Import)
		if !ok || runtimeOnly && decl.TypeOnly {
			continue
		}
		for _, spec := range decl.Specifiers {
			if spec.Imported.Name != name || runtimeOnly && spec.TypeOnly {
				continue
			}
			if !w.matchesExport(path, decl.Path(), targetPath, name) {
				break
			}
			matches = append(matches, spec)
		}
	}
	return matches
}

// Bound disk text independently of the compact reference graph.
const referenceSourceBudget = 8 << 20

func (w Workspace) diskReference(path string) (*referenceFile, error) {
	index := w.Imports
	watched := index != nil && index.Watched && len(w.Roots) != 0
	if watched && index.referenceSources[path] != nil {
		return index.referenceSources[path], nil
	}
	source, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return &referenceFile{source: source}, nil
}

func (w Workspace) cacheReference(path string, file *referenceFile) {
	index := w.Imports
	if file == nil || index == nil || !index.Watched || index.referenceSources[path] != nil {
		return
	}
	if cap(file.source) <= referenceSourceBudget-index.referenceBytes && workspaceImportFile(w.Roots, path) {
		if index.referenceSources == nil {
			index.referenceSources = make(map[string]*referenceFile)
		}
		index.referenceSources[path] = file
		index.referenceBytes += cap(file.source)
	}
}

func (w Workspace) referenceSource(path string) (*referenceFile, error) {
	file, err := w.diskReference(path)
	w.cacheReference(path, file)
	return file, err
}

func (w Workspace) openReference(doc *Document, path string) *Document {
	uri := URI(path)
	if doc != nil && uri == doc.URI {
		return doc
	}
	if w.OpenDocument != nil {
		return w.OpenDocument(uri)
	}
	return nil
}

func (w Workspace) referenceDocument(doc *Document, path, name string) *Document {
	if file := w.openReference(doc, path); file != nil {
		return file
	}
	file, err := w.referenceSource(path)
	if err != nil || name != "" && !bytes.Contains(file.source, []byte(name)) && !bytes.Contains(file.source, []byte("\\u")) {
		return nil
	}
	if w.watchedReferences() {
		entries := w.Imports.closedReferences
		for i, entry := range entries {
			if entry.path == path {
				if entry.doc.Source != string(file.source) || !w.Imports.references.CanReuseAnalysis(path) {
					w.Imports.closedReferences = slices.Delete(entries, i, i+1)
					break
				}
				copy(entries[i:], entries[i+1:])
				entries[len(entries)-1] = entry
				return entry.doc
			}
		}
	}
	return ParseDocument(URI(path), string(file.source))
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
		if !ok || key.name != name {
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
	_, key := d.fieldAt(position)
	if key == nil {
		return nil, Range{}
	}
	name := key.name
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
				if field, ok := child.(*syntax.InterfaceProperty); ok && field.Name.Name == name {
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
			if !ok || key.name != name || id != nil && d.Analysis.Bindings[id] != nil {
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

func (d *Document) specialReferences(position Position, binding *analysis.Binding, includeDeclaration bool, workspace *Workspace) ([]Location, bool) {
	if parameter, _ := d.documentationParameterAt(position); parameter != nil {
		return d.referencesTo(d.Analysis.Bindings[parameter], includeDeclaration), true
	}
	if annotation, _ := d.localAnnotationAt(position); annotation != nil {
		return d.annotationReferences(annotation, includeDeclaration), true
	}
	if binding == nil {
		if group, _ := d.localFieldAt(position); group != nil {
			uri := d.URI
			if group.source != "" {
				uri = group.source
			}
			if (group.exported || uri != d.URI) && workspace != nil {
				target := Location{uri, group.declaration}
				return workspace.memberReferences(d, target, group.name, includeDeclaration, false), true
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
	locations, _ := w.resolveReferencesAcrossFiles(doc, position, includeDeclaration, false)
	return locations
}

func (w Workspace) resolveReferencesAcrossFiles(doc *Document, position Position, includeDeclaration, rename bool) ([]Location, error) {
	if source, _ := w.reexportAt(doc, position, true); source.Name != nil {
		if source.PublicAlias {
			target := referenceTarget{path: source.Path, alias: source.Name}
			return w.referencesTo(doc, nil, target, includeDeclaration, rename), nil
		}
		doc = w.document(source.Path)
		if doc == nil {
			return nil, nil
		}
		position = LSPRange(source.Name).Start
	}
	binding, identifier := doc.bindingAt(position)
	if references, found := doc.specialReferences(position, binding, includeDeclaration, &w); found {
		return references, nil
	}
	if !rename {
		if operator := doc.operatorAt(position); operator != nil {
			if owner := w.operatorLocation(doc, operator); owner != nil {
				return w.operatorReferences(doc, *owner, operator.name.Name, includeDeclaration), nil
			}
		}
		if name := doc.operatorDeclarationAt(position); name != nil {
			return w.operatorReferences(doc, Location{doc.URI, LSPRange(name)}, name.Name, includeDeclaration), nil
		}
	}
	if target, name := doc.extensionAt(position, binding); target != nil {
		return w.memberReferences(doc, *target, name, includeDeclaration, true), nil
	}
	if target := w.memberSymbolAt(doc, binding); target != nil {
		return w.memberReferences(doc, *target, identifier.Name, includeDeclaration, false), nil
	}
	member := doc.memberAt(position)
	if target, property := doc.memberReference(member, rename); target != nil {
		_, extension := doc.Analysis.MemberExtension(member)
		return w.memberReferences(doc, *target, property.name, includeDeclaration, extension), nil
	}
	if locations, found := w.typeReferencesAt(doc, position, binding, includeDeclaration, rename); found {
		return locations, nil
	}
	target := w.referenceTarget(doc, binding, position)
	id := target.identifier()
	if rename && id == nil {
		if _, specifier := namedImport(binding); specifier != nil && specifier.Local == nil {
			return nil, fmt.Errorf("Cannot rename %q without its source declaration", specifier.Imported.Name)
		}
	}
	locations := w.referencesTo(doc, binding, target, includeDeclaration, rename)
	if rename && id != nil && !slices.Contains(locations, Location{URI(target.path), LSPRange(id)}) {
		return nil, nil
	}
	return locations, nil
}

func (w Workspace) referencesTo(doc *Document, binding *analysis.Binding, target referenceTarget, includeDeclaration, rename bool) []Location {
	if target.identifier() == nil {
		return doc.referencesTo(binding, includeDeclaration)
	}
	if dir := filepath.Dir(target.path); len(w.Roots) == 0 && dir == filepath.Dir(dir) {
		return doc.referencesTo(binding, includeDeclaration)
	}
	locations := make([]Location, 0)
	found := false
	// A rename stops at "as". Find References also visits consumers under
	// each public name. A cycle can revisit the same binding.
	targets := []referenceTarget{target}
	visited := make(map[Location]bool)
	for len(targets) > 0 {
		entry := targets[0]
		targets = targets[1:]
		id := entry.identifier()
		declaration := Location{URI(entry.path), LSPRange(id)}
		if visited[declaration] {
			continue
		}
		visited[declaration] = true
		for path, candidate := range w.referencePrograms(doc, entry.path, id.Name) {
			if path == entry.path {
				found = true
				if entry.typ != nil {
					if candidate.Analysis == nil {
						candidate = candidate.analyzedForReferences(w, doc)
					}
					locations = append(locations, candidate.typedReferences(id, entry.typ.location, includeDeclaration)...)
				} else if entry.alias == nil {
					locations = append(locations, entry.doc.referencesTo(entry.binding, includeDeclaration)...)
				} else if includeDeclaration {
					locations = append(locations, declaration)
				}
				continue
			}
			for _, spec := range w.matchingReexports(candidate, path, entry.path, id.Name, false) {
				locations = append(locations, Location{candidate.URI, LSPRange(spec.LocalIdentifier())})
				if !rename && spec.Local != nil {
					targets = append(targets, referenceTarget{path: path, alias: spec.Exported})
				}
			}
			for _, specifier := range w.matchingImports(candidate, path, entry.path, id.Name, false) {
				if candidate.Analysis == nil {
					candidate = candidate.analyzedForReferences(w, doc)
					if candidate.Analysis == nil {
						break
					}
				}
				if specifier.Local != nil {
					locations = append(locations, Location{candidate.URI, LSPRange(specifier.Imported)})
					if rename {
						continue
					}
				}
				locations = append(locations, candidate.importReferences(specifier.BoundName(), includeDeclaration)...)
			}
		}
	}
	if !found && len(locations) == 0 {
		return doc.referencesTo(binding, includeDeclaration)
	}
	return locations
}

// Operators are spelled as punctuation at use sites. Use the same resolved
// declaration as definition lookup, including the exact overload range.
func (w Workspace) operatorReferences(doc *Document, target Location, name string, includeDeclaration bool) []Location {
	path, _ := FilePath(target.URI)
	token := strings.TrimPrefix(name, "operator")
	if token == "==" || token == "<=>" {
		token = "" // Comparison syntax can select a different operator.
	}
	uses := []Location{}
	for _, candidate := range w.referencePrograms(doc, path, token) {
		if candidate.Analysis == nil {
			candidate = candidate.analyzedForReferences(w, doc)
		}
		for operator := range candidate.operators(nil) {
			if operator.name.Name != name {
				continue
			}
			if owner := w.operatorLocation(candidate, operator); owner != nil && *owner == target {
				uses = append(uses, Location{candidate.URI, operator.location})
			}
		}
	}
	slices.SortFunc(uses, func(a, b Location) int {
		if a.URI != b.URI {
			return strings.Compare(a.URI, b.URI)
		}
		return compare(a.Range.Start, b.Range.Start)
	})
	if includeDeclaration {
		return append([]Location{target}, uses...)
	}
	return uses
}
