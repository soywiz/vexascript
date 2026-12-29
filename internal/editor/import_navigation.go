package editor

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf16"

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

func (w Workspace) importedAnnotationDefinition(path string, doc *Document, name string) *Location {
	for _, statement := range doc.Program.Body {
		declaration, imported := statement.(*syntax.Import)
		if !imported {
			continue
		}
		if declaration.DefaultImport != nil && declaration.DefaultImport.Name == name {
			return w.importedDefinition(path, declaration, "default")
		}
		for _, specifier := range declaration.Specifiers {
			if specifier.BoundName().Name == name {
				return w.importedDefinition(path, declaration, specifier.Imported.Name)
			}
		}
	}
	return nil
}

func (doc *Document) memberAt(position Position) *syntax.Member {
	var target *syntax.Member
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if target != nil || !LSPRange(node).contains(position) {
			return false
		}
		member, ok := node.(*syntax.Member)
		if ok {
			if key, known := staticFieldKey(member.Property, member.Computed); known && key.span.contains(position) {
				target = member
			}
		}
		return target == nil
	}, nil)
	return target
}

func (doc *Document) sourcedMember(member *syntax.Member) *Location {
	if doc.Analysis == nil || member == nil {
		return nil
	}
	if file, declaration := doc.Analysis.MemberSource(member); declaration != nil && file != "" {
		location := URI(file)
		_, extension := doc.Analysis.MemberExtension(member)
		// Optional receivers may retain the field source even when the
		// property itself has no binding. Require the exact declaration.
		if id, ok := declaration.(*syntax.Identifier); ok {
			if binding := doc.Analysis.Bindings[id]; binding != nil && id == binding.Name {
				switch binding.Declaration.(type) {
				case *syntax.Field, *syntax.PrimaryParameter:
					return &Location{location, LSPRange(id)}
				}
			}
		}
		if location != doc.URI || extension {
			return &Location{location, LSPRange(declaration)}
		}
	}
	return nil
}

// A declaration from an ambient namespace can carry the caller's path.
// Require node identity in the current AST before using a local range.
func (doc *Document) localInterfaceProperty(member *syntax.Member) *syntax.InterfaceProperty {
	file, declaration := doc.Analysis.MemberSource(member)
	if declaration == nil || file == "" || URI(file) != doc.URI {
		return nil
	}
	for _, statement := range doc.Program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if owner, ok := statement.(*syntax.Interface); ok {
			for _, child := range owner.Members {
				if field, ok := child.(*syntax.InterfaceProperty); ok && field.Name == declaration {
					return field
				}
			}
		}
	}
	return nil
}

// Follow a binding's annotation in its declaration scope, including a
// local generic alias. Destructuring and foreign documents own other ranges.
func (doc *Document) bindingObjectType(id *syntax.Identifier) *syntax.Identifier {
	binding := doc.Analysis.Bindings[id]
	if binding == nil {
		return nil
	}
	var annotation *syntax.Identifier
	switch node := binding.Declaration.(type) {
	case *syntax.Parameter:
		if node.Name == binding.Name {
			annotation = node.TypeAnnotation
		}
	case *syntax.Variable:
		if node.Name == binding.Name {
			annotation = node.TypeAnnotation
		}
	}
	if annotation == nil || strings.HasPrefix(annotation.Name, "{") {
		return annotation
	}
	name, _, _ := strings.Cut(annotation.Name, "<")
	file, declaration := doc.Analysis.TypeDeclaration(name, annotation.Range.Start.Offset)
	if alias, ok := declaration.(*syntax.TypeAlias); ok && file != "" && URI(file) == doc.URI {
		return alias.TargetType
	}
	return nil
}

func (doc *Document) localPropertyDefinition(member *syntax.Member) *Location {
	var path []string
	var annotation *syntax.Identifier
	for member != nil {
		key, known := staticFieldKey(member.Property, member.Computed)
		if member.Computed && !known {
			if !strings.HasSuffix(doc.Analysis.TextualType(member.Object), "[]") {
				return nil
			}
		} else {
			if field := doc.localInterfaceProperty(member); field != nil {
				if len(path) == 0 {
					return &Location{doc.URI, LSPRange(field.Name)}
				}
				annotation = field.TypeAnnotation
				break
			}
			if !known {
				return nil
			}
			path = append(path, key.name)
		}
		if id, ok := member.Object.(*syntax.Identifier); ok {
			annotation = doc.bindingObjectType(id)
		}
		member, _ = member.Object.(*syntax.Member)
	}
	if annotation != nil {
		slices.Reverse(path)
		if span, found := doc.Program.ObjectTypePropertyPath(annotation.Location(), path); found {
			return &Location{doc.URI, FromSourceRange(span)}
		}
	}
	return nil
}

func (w Workspace) namespaceMemberDefinition(path string, doc *Document, position Position) *Location {
	if doc.Analysis == nil {
		return nil
	}
	member := doc.memberAt(position)
	if target := doc.sourcedMember(member); target != nil {
		return target
	}
	if member == nil {
		return nil
	}
	if location := doc.localPropertyDefinition(member); location != nil {
		return location
	}
	receiver, properties := jsonMemberReceiver(member)
	if receiver == nil {
		return nil
	}
	binding := doc.Analysis.Bindings[receiver]
	if binding == nil {
		return nil
	}
	imported, ok := binding.Declaration.(*syntax.Import)
	if !ok || (imported.NamespaceImport != binding.Name && imported.DefaultImport != binding.Name) {
		return nil
	}
	source := modulegraph.ModuleSource(path, imported.Path(), w.openProgram)
	if content, start, end, found := modulegraph.JSONPropertyLocation(source, properties); found {
		return &Location{URI(source), Range{sourcePosition(content, start), sourcePosition(content, end)}}
	}
	if len(properties) == 1 {
		if path, declaration := modulegraph.NamespaceMemberDefinition(path, imported.Path(), properties[0], w.openProgram); declaration != nil {
			return &Location{URI(path), LSPRange(declaration)}
		}
	}
	return nil
}

func jsonMemberReceiver(member *syntax.Member) (*syntax.Identifier, []string) {
	var properties []string
	for {
		property, ok := member.Property.(*syntax.Identifier)
		if !ok || member.Computed {
			return nil, nil
		}
		properties = append(properties, property.Name)
		if receiver, ok := member.Object.(*syntax.Identifier); ok {
			slices.Reverse(properties)
			return receiver, properties
		}
		parent, ok := member.Object.(*syntax.Member)
		if !ok {
			return nil, nil
		}
		member = parent
	}
}

func sourcePosition(source []byte, offset int) Position {
	prefix := source[:offset]
	lineStart := bytes.LastIndexByte(prefix, '\n') + 1
	return Position{bytes.Count(prefix, []byte{'\n'}), len(utf16.Encode([]rune(string(prefix[lineStart:]))))}
}

func (w Workspace) inlineImportTypeReference(path string, doc *Document, pos Position) (*Location, string, Range) {
	var target *Location
	var label string
	var selected Range
	offset := byteOffset(doc.Source, pos)
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if target != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if identifier, ok := node.(*syntax.Identifier); ok && strings.Contains(identifier.Name, "import(") {
			specifier, members, span := doc.Program.ImportTypeMemberAt(identifier.Range, offset)
			if specifier == "" || strings.HasPrefix(specifier, ".") || strings.HasPrefix(specifier, "/") {
				return false
			}
			if source, declaration := modulegraph.ImportedTypeMemberDefinition(path, specifier, members, w.openProgram); declaration != nil {
				target = &Location{URI(source), LSPRange(declaration)}
				quoted, _ := json.Marshal(specifier)
				label = "type import(" + string(quoted) + ")." + strings.Join(members, ".")
				selected = FromSourceRange(span)
			}
		}
		return target == nil
	}, nil)
	return target, label, selected
}
