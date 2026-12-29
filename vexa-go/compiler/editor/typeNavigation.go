package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type typeNavigation struct {
	location    Location
	declaration syntax.Node
	name        string
	span        Range
	offset      int
	heritage    bool
}

func typeDeclarationName(declaration syntax.Node) *syntax.Identifier {
	switch declaration := declaration.(type) {
	case *syntax.Class:
		return declaration.Name
	case *syntax.Interface:
		return declaration.Name
	case *syntax.TypeAlias:
		return declaration.Name
	case *syntax.Enum:
		return declaration.Name
	case *syntax.TypeParameter:
		return declaration.Name
	default:
		return nil
	}
}

func (d *Document) typeNavigationFor(name string, span lexer.Range, heritage bool) *typeNavigation {
	path, declaration := d.Analysis.TypeDeclaration(name, span.Start.Offset)
	if identifier := typeDeclarationName(declaration); identifier != nil {
		uri := d.URI
		if path != "" {
			uri = URI(path)
		}
		return &typeNavigation{Location{uri, LSPRange(identifier)}, declaration, name, FromSourceRange(span), span.Start.Offset, heritage}
	}
	return nil
}

func (d *Document) typeNavigationAt(pos Position) *typeNavigation {
	if d.Analysis == nil || d.Program == nil {
		return nil
	}
	var result *typeNavigation
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		for _, annotation := range typeAnnotations(node) {
			if annotation == nil || !LSPRange(annotation).contains(pos) {
				continue
			}
			token, name, value := d.Program.TypeReferenceAt(annotation.Range, pos.Line, pos.Character)
			if !value && name != "" && (strings.Contains(name, ".") || analysis.HasNamedTypeReference(annotation, name)) {
				class, heritage := node.(*syntax.Class)
				result = d.typeNavigationFor(name, token.Range, heritage && class.ExtendsType == annotation)
				if result != nil {
					return false
				}
			}
		}
		return true
	}, nil)
	return result
}

func (d *Document) typeSymbolAt(pos Position, binding *analysis.Binding) *typeNavigation {
	if navigation := d.typeNavigationAt(pos); navigation != nil {
		return navigation
	}
	if d.Program == nil || d.Analysis == nil {
		return nil
	}
	if binding != nil {
		if name := typeDeclarationName(binding.Declaration); name == binding.Name {
			uri := d.URI
			if path := binding.SourcePath(); path != "" {
				uri = URI(path)
			}
			return &typeNavigation{Location{uri, LSPRange(name)}, binding.Declaration, name.Name, LSPRange(name), name.Range.Start.Offset, false}
		}
		if _, specifier := namedImport(binding); specifier != nil && specifier.Local == nil {
			name := specifier.Imported
			return d.typeNavigationFor(name.Name, name.Range, false)
		}
	}
	var result *typeNavigation
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if name := typeDeclarationName(node); name != nil && LSPRange(name).contains(pos) {
			result = &typeNavigation{Location{d.URI, LSPRange(name)}, node, name.Name, LSPRange(name), name.Range.Start.Offset, false}
		}
		return result == nil
	}, nil)
	return result
}

func (w Workspace) typeQueryNavigation(doc *Document, pos Position) *callNavigation {
	if doc.Analysis == nil || doc.Program == nil {
		return nil
	}
	var result *callNavigation
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		for _, annotation := range typeAnnotations(node) {
			if annotation == nil || !LSPRange(annotation).contains(pos) {
				continue
			}
			token, name, value := doc.Program.TypeReferenceAt(annotation.Range, pos.Line, pos.Character)
			if !value {
				continue
			}
			binding, label := doc.Analysis.TypeQueryHover(name, token.Range.Start.Offset)
			if binding != nil {
				location := Location{doc.URI, LSPRange(binding.Name)}
				if path, ok := FilePath(doc.URI); ok {
					if target := w.importedAnnotationDefinition(path, doc, name); target != nil {
						location = *target
					}
				}
				result = &callNavigation{location: location, label: label, span: FromSourceRange(token.Range)}
				return false
			}
		}
		return true
	}, nil)
	return result
}
