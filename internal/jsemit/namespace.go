package jsemit

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) namespace(node *syntax.Namespace) string {
	if node.Declared {
		return ""
	}
	name := node.Names[0].Name
	var lines []string
	for _, child := range node.Body.Body {
		if export, ok := child.(*syntax.Export); ok {
			lines = append(lines, e.statement(export.Declaration))
			for _, exported := range e.runtimeExportNames(export.Declaration) {
				lines = append(lines, node.Names[len(node.Names)-1].Name+"."+exported+" = "+exported+";")
			}
		} else {
			lines = append(lines, e.statement(child))
		}
	}
	for i := len(node.Names) - 1; i > 0; i-- {
		child := node.Names[i].Name
		parent := node.Names[i-1].Name
		init := "(function (" + child + ") {\n" + indentLines(strings.Join(lines, "\n")) +
			"\n})(" + parent + "." + child + " || (" + parent + "." + child + " = {}));"
		lines = []string{init}
	}
	return "var " + name + ";\n(function (" + name + ") {\n" +
		indentLines(strings.Join(lines, "\n")) + "\n})(" + name + " || (" + name + " = {}));"
}

func indentLines(body string) string {
	return "  " + strings.ReplaceAll(body, "\n", "\n  ")
}

func (e emitter) enum(node *syntax.Enum) string {
	name := node.Name.Name
	function, indent := "(function (", "  "
	if e.compactEnumWrapper {
		// VexaScript dependencies are emitted as JavaScript before the module
		// transformer formats their generated function expressions.
		function, indent = "(function(", ""
	}
	lines := []string{"var " + name + ";", function + name + ") {"}
	next := float64(0)
	for _, member := range node.Members {
		key := quoted(member.Name.Name)
		if member.Initializer == nil {
			lines = append(lines, indent+fmt.Sprintf("%s[%s[%s] = %g] = %s;", name, name, key, next, key))
			next++
			continue
		}
		initializer := e.expression(member.Initializer, 0)
		if value, ok := member.Initializer.(*syntax.Literal); ok && value.Kind == syntax.StringLiteral {
			lines = append(lines, indent+fmt.Sprintf("%s[%s] = %s;", name, key, initializer))
		} else {
			lines = append(lines, indent+fmt.Sprintf("%s[%s[%s] = %s] = %s;", name, name, key, initializer, key))
		}
		next = 0
		if literal, ok := member.Initializer.(*syntax.Literal); ok {
			switch {
			case literal.Kind == syntax.IntLiteral:
				next = literal.Value.(float64) + 1
			case literal.Kind == syntax.CharacterLiteral:
				next = float64(literal.Value.(int) + 1)
			}
		}
	}
	lines = append(lines, "})("+name+" || ("+name+" = {}));")
	return strings.Join(lines, "\n")
}

func (e emitter) enumLookup(declaration *syntax.Enum, object, value string) string {
	keys := make([]string, len(declaration.Members))
	for i, member := range declaration.Members {
		keys[i] = member.Name.Name
	}
	names, _ := Stringify(keys)
	return "(function ($enum, $key) { return " + string(names) +
		".includes($key) ? $enum[$key] : Object.values($enum).includes($key) ? $key : undefined; })(" +
		object + ", " + value + ")"
}
