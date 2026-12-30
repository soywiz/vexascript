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
			target.name = declaration.Name
		case *syntax.Method:
			target.name = declaration.Name
		default:
			return nil
		}
		return target
	}
	return nil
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
