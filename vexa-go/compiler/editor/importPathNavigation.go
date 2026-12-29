package editor

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
