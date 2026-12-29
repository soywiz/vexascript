package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type operatorTarget struct {
	location    Range
	declaration syntax.Node
	name        *syntax.Identifier
	owner       *syntax.Class
	source      string
	result      string
	parameters  []*syntax.Parameter
}

func (d *Document) operatorAt(pos Position) *operatorTarget {
	if d.Analysis == nil {
		return nil
	}
	for expression, operator := range d.Analysis.OperatorCalls {
		if !LSPRange(expression).contains(pos) {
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
		if !found || !location.contains(pos) {
			continue
		}
		target := &operatorTarget{location: location, declaration: operator.Declaration, owner: operator.Owner, source: operator.SourcePath(), result: operator.Type}
		switch declaration := operator.Declaration.(type) {
		case *syntax.Function:
			target.name, target.parameters = declaration.Name, declaration.Parameters
		case *syntax.Method:
			target.name, target.parameters = declaration.Name, declaration.Parameters
		default:
			return nil
		}
		return target
	}
	return nil
}

func (d *Document) operatorHover(target *operatorTarget) *Hover {
	kind, documentation := "method", ""
	if function, extension := target.declaration.(*syntax.Function); extension {
		kind = "function"
		documentation = readDocumentation(function.Comments)
	}
	label := kind + " " + target.name.Name + ": " + formatFunctionTypeLabel(d.parameterLabels(target.parameters, inferredParameters), target.result)
	return markdownHover(label, documentation, target.location)
}

func (w Workspace) operatorDefinition(doc *Document, pos Position) *Location {
	target := doc.operatorAt(pos)
	if target == nil {
		return nil
	}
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
