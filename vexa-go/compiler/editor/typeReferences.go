package editor

import (
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func typeAnnotations(node syntax.Node) []*syntax.Identifier {
	switch node := node.(type) {
	case *syntax.Variable:
		return []*syntax.Identifier{node.TypeAnnotation, node.ReceiverType}
	case *syntax.Call:
		return node.TypeArguments
	case *syntax.New:
		return node.TypeArguments
	case *syntax.AnnotationApplication:
		return node.TypeArguments
	case *syntax.Arrow:
		return []*syntax.Identifier{node.ReturnType}
	case *syntax.BindingItem:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.CatchClause:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.ClassDelegate:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.Parameter:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.PrimaryParameter:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.Field:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.InterfaceProperty:
		return []*syntax.Identifier{node.TypeAnnotation}
	case *syntax.Function:
		return []*syntax.Identifier{node.ReturnType, node.ReceiverType}
	case *syntax.Method:
		return []*syntax.Identifier{node.ReturnType}
	case *syntax.InterfaceMethod:
		return []*syntax.Identifier{node.ReturnType}
	case *syntax.Class:
		return append([]*syntax.Identifier{node.ExtendsType}, node.ImplementsTypes...)
	case *syntax.Interface:
		return node.ExtendsTypes
	case *syntax.TypeParameter:
		return []*syntax.Identifier{node.Constraint, node.DefaultType}
	case *syntax.TypeAlias:
		return []*syntax.Identifier{node.TargetType}
	case *syntax.Assertion:
		return []*syntax.Identifier{node.TypeAnnotation}
	default:
		return nil
	}
}

func visitTypeAnnotations(program *syntax.Program, visit func(*syntax.Identifier)) {
	syntax.WalkNodes(program, func(node syntax.Node) bool {
		for _, annotation := range typeAnnotations(node) {
			if annotation != nil {
				visit(annotation)
			}
		}
		return true
	}, nil)
}

func (target *typeNavigation) renameable() bool {
	path, file := FilePath(target.location.URI)
	return !file || filepath.Ext(path) == ".vx"
}

// An annotation has no value binding. Match it to the local name of the
// import. For an explicit import token use its own specifier, since two
// modules may export the same name under different local aliases.
func (d *Document) typeImportAt(pos Position, binding *analysis.Binding) (*typeNavigation, *syntax.Import, *syntax.ImportBinding) {
	if d.Analysis == nil {
		return nil, nil, nil
	}
	decl, spec := namedImport(binding)
	if public := importedAliasAt(d, pos); public != nil {
		decl, spec = importAt(d, pos), public
	}
	if spec != nil {
		name := spec.BoundName()
		return d.typeNavigationFor(name.Name, name.Range, false), decl, spec
	}
	target := d.typeSymbolAt(pos, binding)
	if target != nil && target.location.URI != d.URI {
		for _, statement := range d.Program.Body {
			if decl, ok := statement.(*syntax.Import); ok {
				for _, spec := range decl.Specifiers {
					if spec.BoundName().Name == target.name {
						return target, decl, spec
					}
				}
			}
		}
	}
	return target, nil, nil
}

func (w Workspace) typeReferencesAt(doc *Document, pos Position, binding *analysis.Binding, includeDeclaration, rename bool) ([]Location, bool) {
	target, decl, spec := doc.typeImportAt(pos, binding)
	if target == nil {
		return nil, false
	}
	if spec != nil && spec.Local != nil && !LSPRange(spec.Imported).contains(pos) {
		return doc.typedReferences(spec.Local, target.location, includeDeclaration), true
	}
	if spec != nil {
		current, _ := FilePath(doc.URI)
		source := modulegraph.LocalExportSource(current, decl.Path(), spec.Imported.Name, true, w.openProgram)
		if source.PublicAlias {
			entry := referenceTarget{path: source.Path, alias: source.Name}
			return w.referencesTo(doc, nil, entry, includeDeclaration, rename), true
		}
	}
	if rename && !target.renameable() {
		return nil, false
	}
	path, file := FilePath(target.location.URI)
	_, parameter := target.declaration.(*syntax.TypeParameter)
	if dir := filepath.Dir(path); !file || parameter || len(w.Roots) == 0 && dir == filepath.Dir(dir) {
		return doc.typedReferences(typeDeclarationName(target.declaration), target.location, includeDeclaration), true
	}
	entry := referenceTarget{path: path, typ: target}
	return w.referencesTo(doc, nil, entry, includeDeclaration, rename), true
}

func (d *Document) importReferences(name *syntax.Identifier, includeDeclaration bool) []Location {
	if origin := d.typeNavigationFor(name.Name, name.Range, false); origin != nil {
		return d.typedReferences(name, origin.location, includeDeclaration)
	}
	return d.referencesTo(d.Analysis.Bindings[name], includeDeclaration)
}

func (d *Document) typedReferences(id *syntax.Identifier, declaration Location, includeDeclaration bool) []Location {
	if d.Analysis == nil || d.Program == nil || id == nil {
		return nil
	}
	span := LSPRange(id)
	binding, _ := d.bindingAt(span.Start)
	var locations []Location
	if binding != nil && LSPRange(binding.Name) == span {
		locations = d.referencesTo(binding, includeDeclaration)
	} else if includeDeclaration && declaration.URI == d.URI {
		locations = append(locations, declaration)
	}
	visitTypeAnnotations(d.Program, func(annotation *syntax.Identifier) {
		if !analysis.HasNamedTypeReference(annotation, id.Name) {
			return
		}
		for _, token := range d.Program.TypeIdentifiers(annotation.Range) {
			if token.Value.String() == id.Name {
				if origin := d.typeNavigationFor(id.Name, token.Range, false); origin != nil && origin.location == declaration {
					locations = append(locations, Location{d.URI, origin.span})
				}
			}
		}
	})
	slices.SortFunc(locations, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
	return slices.Compact(locations)
}
