package jsemit

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) array(node *syntax.Array) string {
	for _, child := range node.Elements {
		if _, conditional := child.(*syntax.If); conditional {
			if _, lowered := e.controlValues[child]; !lowered {
				return e.emitControlInitializer(node)
			}
		}
	}
	elements := make([]string, len(node.Elements))
	for i, child := range node.Elements {
		elements[i] = e.expression(child, 0)
	}
	trailingComma := ""
	if len(node.Elements) > 0 {
		if last, ok := node.Elements[len(node.Elements)-1].(syntax.Base); ok && last.Kind == syntax.ArrayHole {
			trailingComma = ","
		}
	}
	return "[" + strings.Join(elements, ", ") + trailingComma + "]"
}

func (e emitter) isAwait(node syntax.Node) bool {
	unary, ok := node.(*syntax.Unary)
	return ok && unary.Operator == "await" || e.autoAwaited[node]
}

func (e emitter) comprehension(node *syntax.Comprehension) string {
	name := syntax.UnusedIdentifierName(node, fmt.Sprintf("$$comprehension_%d", *e.generated))
	*e.generated++
	items := syntax.UnusedIdentifierName(node, "$$items")
	source := e.expression(node.Iterable, 0)
	appendValue := func(value controlValue) []string {
		return []string{name + ".push(" + value.code + ");"}
	}
	loop := "for (" + e.iterator(node.Iterator) + " of " + items + ") " + e.lowerComprehensionBody(node, appendValue)
	body := "(" + items + ") => { const " + name + " = []; " + loop + " return " + name + "; })(" + source + ")"
	if syntax.SomeInFunction(node.Body, e.isAwait) {
		return "(await (async " + body + ")"
	}
	return "(" + body
}

func (e emitter) iterator(node syntax.Node) string {
	switch n := node.(type) {
	case *syntax.Variable:
		return strings.TrimSuffix(e.statement(n), ";")
	case *syntax.LoopVariable:
		kind := n.DeclarationKind
		if kind == "val" {
			kind = "const"
		}
		return kind + " " + e.binding(n.Name)
	case *syntax.Identifier, *syntax.ObjectBinding, *syntax.ArrayBinding:
		return "const " + e.binding(n)
	default:
		return e.expression(n, 0)
	}
}

func (e emitter) binding(node syntax.Node) string {
	switch n := node.(type) {
	case *syntax.Identifier:
		return e.bindingName(n)
	case *syntax.ArrayBinding:
		parts := make([]string, len(n.Elements))
		for i, element := range n.Elements {
			parts[i] = e.binding(element)
		}
		tail := ""
		if len(parts) > 0 && parts[len(parts)-1] == "" {
			tail = ","
		}
		return "[" + strings.Join(parts, ", ") + tail + "]"
	case *syntax.ObjectBinding:
		if len(n.Elements) == 0 {
			return "{}"
		}
		parts := make([]string, len(n.Elements))
		for i, element := range n.Elements {
			parts[i] = e.binding(element)
		}
		return "{ " + strings.Join(parts, ", ") + " }"
	case *syntax.BindingItem:
		text := e.binding(n.Name)
		if n.PropertyName != nil {
			key := e.expression(n.PropertyName, 0)
			if n.Computed {
				key = "[" + key + "]"
			}
			text = key + ": " + text
		}
		if n.Rest {
			text = "..." + text
		}
		if n.Initializer != nil {
			text += " = " + e.expression(n.Initializer, 0)
		}
		return text
	case syntax.Base:
		if n.Kind == syntax.BindingHole {
			return ""
		}
	}
	panic(fmt.Sprintf("cannot emit binding %T", node))
}
