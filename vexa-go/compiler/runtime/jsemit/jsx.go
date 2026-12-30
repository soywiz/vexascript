package jsemit

import (
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var plainIdentifier = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

func (e emitter) jsxProperties(attributes []syntax.Node) string {
	if len(attributes) == 0 {
		return "null"
	}
	properties := make([]string, len(attributes))
	for index, node := range attributes {
		switch attribute := node.(type) {
		case *syntax.JSXContainer:
			properties[index] = "..." + e.expression(attribute.Expression, 1)
		case *syntax.JSXAttribute:
			name := attribute.Name
			if name == "__proto__" {
				// A bare __proto__ sets the prototype instead of creating a prop.
				name = "[" + quoted(name) + "]"
			} else if !plainIdentifier.MatchString(name) {
				name = quoted(name)
			}
			value := "true"
			if attribute.Value != nil {
				value = e.expression(attribute.Value, 0)
			}
			properties[index] = name + ": " + value
		}
	}
	return "{ " + strings.Join(properties, ", ") + " }"
}

func (e emitter) jsxCall(tag, props string, children []syntax.Node) string {
	args := []string{tag, props}
	for _, child := range children {
		args = append(args, e.expression(child, 0))
	}
	return e.options.JSXFactory + "(" + strings.Join(args, ", ") + ")"
}
