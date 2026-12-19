package jsemit

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) array(node *syntax.Array) string {
	elements := make([]string, len(node.Elements))
	for i, child := range node.Elements {
		if conditional, ok := child.(*syntax.If); ok && conditional.ElseBranch == nil {
			then := conditional.ThenBranch.(*syntax.Expression)
			elements[i] = "...(" + e.expression(conditional.Condition, 0) + " ? [" + e.expression(then.Expression, 0) + "] : [])"
		} else {
			elements[i] = e.expression(child, 0)
		}
	}
	trailingComma := ""
	if len(node.Elements) > 0 {
		if last, ok := node.Elements[len(node.Elements)-1].(syntax.Base); ok && last.Kind == syntax.ArrayHole {
			trailingComma = ","
		}
	}
	return "[" + strings.Join(elements, ", ") + trailingComma + "]"
}

func (e emitter) comprehension(node *syntax.Comprehension) string {
	name := fmt.Sprintf("$$comprehension_%d", *e.generated)
	*e.generated++
	expression := node.Body
	prefix := ""
	if conditional, ok := node.Body.(*syntax.If); ok && conditional.ElseBranch == nil {
		prefix = "if (" + e.expression(conditional.Condition, 0) + ") "
		expression = conditional.ThenBranch.(*syntax.Expression).Expression
	}
	push := prefix + name + ".push(" + e.expression(expression, 0) + ");"
	loop := "for (" + e.iterator(node.Iterator) + " of " + e.expression(node.Iterable, 0) + ") " + push
	return "(() => { const " + name + " = []; " + loop + " return " + name + "; })()"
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
