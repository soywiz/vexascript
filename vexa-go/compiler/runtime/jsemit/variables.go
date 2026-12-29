package jsemit

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) variableStatement(statement *syntax.Variable) string {
	kind := statement.DeclarationKind
	if kind == "val" {
		kind = "const"
	}
	declarations := statement.Declarators()
	parts := make([]string, len(declarations))
	separate := false
	for i, declaration := range declarations {
		name := e.binding(declaration.Name)
		if declaration.Delegate != nil {
			parts[i] = "__$delegate_" + name + " = " + e.expression(declaration.Delegate, 0)
			separate = true
		} else if declaration.Initializer != nil {
			if id, ok := declaration.Name.(*syntax.Identifier); ok {
				parts[i] = name + " = " + e.namedInitializer(declaration.Initializer, id.Name)
			} else {
				parts[i] = name + " = " + e.expression(declaration.Initializer, 0)
			}
		} else {
			parts[i] = name
		}
	}
	if !separate {
		return kind + " " + strings.Join(parts, ", ") + ";"
	}
	for i, declaration := range declarations {
		prefix := kind
		if declaration.Delegate != nil {
			prefix = "const"
		}
		parts[i] = prefix + " " + parts[i] + ";"
	}
	return strings.Join(parts, "\n")
}
