package editor

import (
	"iter"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type operatorTarget struct {
	location    Range
	declaration syntax.Node
	name        *syntax.Identifier
	owner       *syntax.Class
	source      string
	result      string
}

func (d *Document) operatorAt(pos Position) *operatorTarget {
	for target := range d.operators(&pos) {
		return target
	}
	return nil
}

// A scope can contain both unary and binary declarations with the same
// name. Select the declaration under the cursor before consulting bindings.
func (d *Document) operatorDeclarationAt(pos Position) *syntax.Identifier {
	var selected *syntax.Identifier
	if d.Program != nil {
		syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
			switch decl := node.(type) {
			case *syntax.Method:
				if decl.Operator != "" && LSPRange(decl.Name).contains(pos) {
					selected = decl.Name
				}
			case *syntax.Function:
				if decl.Operator != "" && LSPRange(decl.Name).contains(pos) {
					selected = decl.Name
				}
			}
			return selected == nil && (node == d.Program || LSPRange(node).contains(pos))
		}, nil)
	}
	return selected
}

func (d *Document) operators(pos *Position) iter.Seq[*operatorTarget] {
	return func(yield func(*operatorTarget) bool) {
		if d.Analysis == nil {
			return
		}
		for expression, operator := range d.Analysis.OperatorCalls {
			if pos != nil && !LSPRange(expression).contains(*pos) {
				continue
			}
			var location Range
			var found bool
			switch expression := expression.(type) {
			case *syntax.Binary:
				span, ok := d.Program.BinaryOperatorRange(expression)
				location, found = FromSourceRange(span), ok
			case *syntax.Unary:
				token, _, ok := d.Program.BoundaryTokens(expression.Location())
				location, found = FromSourceRange(token.Range), ok
			}
			if !found || pos != nil && !location.contains(*pos) {
				continue
			}
			target := &operatorTarget{location: location, declaration: operator.Declaration, owner: operator.Owner, source: operator.SourcePath(), result: operator.Type}
			switch declaration := operator.Declaration.(type) {
			case *syntax.Function:
				target.name = declaration.Name
			case *syntax.Method:
				target.name = declaration.Name
			default:
				continue
			}
			if !yield(target) {
				return
			}
		}
	}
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

func (w Workspace) operatorHover(d *Document, target *operatorTarget) *Hover {
	if function, extension := target.declaration.(*syntax.Function); extension {
		label := "function " + function.Name.Name + ": " + formatFunctionTypeLabel(d.parameterLabels(function.Parameters, inferredParameters), target.result)
		return markdownHover(label, readDocumentation(function.Comments), target.location)
	}
	owner, method := w.operatorMethod(d, target)
	return markdownHover("method "+owner.methodHoverLabel(method, target.result), readDocumentation(method.Comments), target.location)
}

func (w Workspace) operatorMethod(d *Document, target *operatorTarget) (*Document, *syntax.Method) {
	// An unannotated operator's return type lives in the declaring document.
	method := target.declaration.(*syntax.Method)
	if method.ReturnType != nil || d.Analysis.Bindings[method.Name] != nil {
		return d, method
	}
	location := w.operatorLocation(d, target)
	if location == nil || location.URI == d.URI {
		return d, method
	}
	path, ok := FilePath(location.URI)
	if !ok {
		return d, method
	}
	owner := w.document(path)
	if owner == nil {
		return d, method
	}
	binding, _ := owner.bindingAt(location.Range.Start)
	if binding != nil {
		if declared, ok := binding.Declaration.(*syntax.Method); ok && declared.Name.Name == method.Name.Name {
			return owner, declared
		}
	}
	return d, method
}

func (w Workspace) operatorDefinition(doc *Document, pos Position) *Location {
	target := doc.operatorAt(pos)
	if target == nil {
		return nil
	}
	return w.operatorLocation(doc, target)
}

func (w Workspace) operatorLocation(doc *Document, target *operatorTarget) *Location {
	local := false
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		local = local || node == target.declaration
		return !local
	}, nil)
	if local {
		return &Location{doc.URI, LSPRange(target.name)}
	}
	if target.source != "" {
		return &Location{URI(target.source), LSPRange(target.name)}
	}
	path, hasPath := FilePath(doc.URI)
	if !hasPath || target.owner == nil {
		return nil
	}
	for _, statement := range doc.Program.Body {
		if decl, ok := statement.(*syntax.Import); ok {
			for _, specifier := range decl.Specifiers {
				if doc.Analysis.ImportedClass(specifier.BoundName().Name) == target.owner {
					if location := w.importedDefinition(path, decl, specifier.Imported.Name); location != nil {
						return &Location{location.URI, LSPRange(target.name)}
					}
				}
			}
		}
	}
	return nil
}
