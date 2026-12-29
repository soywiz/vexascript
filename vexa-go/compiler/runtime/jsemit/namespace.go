package jsemit

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) namespace(node *syntax.Namespace) string {
	if node.Declared || len(node.Names) == 0 {
		return ""
	}
	parts := make([]string, len(node.Names))
	for i, name := range node.Names {
		parts[i] = name.Name
	}
	root := parts[0]
	alias := parts[len(parts)-1]
	target := root + " || (" + root + " = {})"
	lines := []string{"var " + root + ";"}
	if len(parts) > 1 {
		for i := range parts {
			path := strings.Join(parts[:i+1], ".")
			lines = append(lines, path+" = "+path+" || {};")
		}
		target = strings.Join(parts, ".")
	}
	lines = append(lines, "(function ("+alias+") {")
	for _, child := range node.Body.Body {
		declaration := child
		export, isExport := child.(*syntax.Export)
		if isExport {
			declaration = export.Declaration
		}
		if code := e.statement(declaration); code != "" {
			lines = append(lines, indentLines(code))
		}
		if !isExport {
			continue
		}
		for _, name := range e.runtimeExportNames(declaration, true) {
			lines = append(lines, "  "+alias+"."+name+" = "+annotatedName(declaration, name)+";")
		}
		if export.Specifiers != nil {
			for _, specifier := range *export.Specifiers {
				lines = append(lines, "  "+alias+"."+specifier.Exported.Name+" = "+specifier.LocalName()+";")
			}
		}
	}
	lines = append(lines, "})("+target+");")
	return strings.Join(lines, "\n")
}

func indentLines(body string) string {
	return "  " + strings.ReplaceAll(body, "\n", "\n  ")
}

func (e emitter) enum(node *syntax.Enum) string {
	if node.Declared {
		return ""
	}
	name := node.Name.Name
	function, indent := "(function (", "  "
	if e.compactEnumWrapper {
		// Source dependencies emitted by VexaScript pass through the module
		// transformer, which compacts the generated function wrapper.
		function, indent = "(function(", ""
	}
	lines := []string{"var " + name + ";", function + name + ") {"}
	next := float64(0)
	previous := ""
	for _, member := range node.Members {
		key := quoted(member.Name.Name)
		if member.Initializer == nil {
			if previous != "" {
				lines = append(lines, indent+fmt.Sprintf("%s[%s[%s] = %s[%s] + 1] = %s;", name, name, key, name, previous, key))
				previous = key
			} else {
				lines = append(lines, indent+fmt.Sprintf("%s[%s[%s] = %g] = %s;", name, name, key, next, key))
				next++
			}
			continue
		}
		initializer := e.expression(member.Initializer, 0)
		if value, ok := member.Initializer.(*syntax.Literal); ok && value.Kind == syntax.StringLiteral {
			lines = append(lines, indent+fmt.Sprintf("%s[%s] = %s;", name, key, initializer))
		} else {
			lines = append(lines, indent+fmt.Sprintf("%s[%s[%s] = %s] = %s;", name, name, key, initializer, key))
		}
		previous = key
		if literal, ok := member.Initializer.(*syntax.Literal); ok {
			switch {
			case literal.Kind == syntax.IntLiteral:
				previous = ""
				next = literal.Value.(float64) + 1
			case literal.Kind == syntax.CharacterLiteral:
				previous = ""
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
