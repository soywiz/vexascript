package analysis

import (
	"cmp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type scopedBindings struct {
	scope *scope
	span  lexer.Range
}

func (r *Result) trackScope(node syntax.Node, scope *scope) {
	if r.scopedBindings != nil {
		r.scopedBindings = append(r.scopedBindings, scopedBindings{scope, node.Location()})
	}
}

func (r *Result) lexicalScope(offset int) *scope {
	var selected *scope
	width := int(^uint(0) >> 1)
	for _, candidate := range r.scopedBindings {
		if start, end := candidate.span.Start.Offset, candidate.span.End.Offset; start <= offset && offset <= end && end-start <= width {
			selected, width = candidate.scope, end-start
		}
	}
	return selected
}

// LexicalBindings returns each enclosing scope's symbols in declaration order,
// starting with the innermost scope and ending with the source file.
func (r *Result) LexicalBindings(offset int) [][]Binding {
	selected := r.lexicalScope(offset)
	var result [][]Binding
	for current := selected; current != nil; current = current.parent {
		var bindings []Binding
		for _, binding := range current.names {
			if binding.Name != nil {
				copy := *binding
				copy.Type = selected.bindingType(binding)
				if method, ok := binding.Declaration.(*syntax.Method); ok && r.methodResults[method] != "" {
					copy.Type = r.methodResults[method]
				}
				bindings = append(bindings, copy)
			}
		}
		for name, alias := range current.aliases {
			var identifier *syntax.Identifier
			switch declaration := alias.definition.(type) {
			case *syntax.TypeAlias:
				identifier = declaration.Name
			case *syntax.Interface:
				identifier = declaration.Name
			}
			if identifier != nil && alias.scope == current && current.names[name] == nil {
				bindings = append(bindings, Binding{Name: identifier, Declaration: alias.definition, Type: name, Kind: "class"})
			}
		}
		slices.SortFunc(bindings, func(a, b Binding) int { return cmp.Compare(a.Name.Range.Start.Offset, b.Name.Range.Start.Offset) })
		if receiver := current.names["this"]; receiver != nil && receiver.Name == nil && current.enclosingClass != nil {
			bindings = append([]Binding{{Name: &syntax.Identifier{Name: "this"}, Kind: "variable", Type: receiver.Type}}, bindings...)
		}
		result = append(result, bindings)
		if current.global {
			break
		}
	}
	return result
}

// HasTypeName reports whether a simple annotation can be resolved in the
// declaration's lexical context.
func (b Binding) HasTypeName(name string) bool {
	if primitiveType(name) != "" || name == "any" || name == "object" || name == "numeric" || name == "symbol" {
		return true
	}
	for owner := b.declaredIn; owner != nil; owner = owner.parent {
		if _, present := owner.aliasAt(name); present {
			return true
		}
		if item := owner.importedType(name); item.Declaration != nil {
			return true
		}
		if binding := owner.names[name]; binding != nil && (binding.Kind == "class" || binding.Kind == "enum") {
			return true
		}
	}
	return false
}

// ImportedFunctionSignature returns the declared signature of an imported function.
func (b Binding) ImportedFunctionSignature() *InvocationSignature {
	if _, ok := b.Declaration.(*syntax.Import); !ok {
		return nil
	}
	item := b.declaredIn.importedType(b.Name.Name)
	function, ok := item.Declaration.(*syntax.Function)
	if !ok || function.ReturnType == nil {
		return nil
	}
	signature := invocationSignature(b.Name.Name, genericSignatureOf(function), nil, function.Comments)
	return &signature
}

// CompletionParameterType renders unresolved parts of structural annotations.
func (b Binding) CompletionParameterType() string {
	if !strings.HasPrefix(b.Type, "{") {
		return b.Type
	}
	shape, known := objectShape(b.Type, b.declaredIn)
	if !known {
		return b.Type
	}
	return shape.render(func(field typeMember) string {
		if typeIdentifier(field.name) && !b.HasTypeName(field.name) {
			return "unknown"
		}
		return field.name
	})
}
