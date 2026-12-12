package jsemit

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) callArguments(callee syntax.Node, arguments []syntax.Node) string {
	if !slices.ContainsFunc(arguments, func(argument syntax.Node) bool {
		_, named := argument.(*syntax.NamedArgument)
		return named
	}) {
		return e.arguments(arguments)
	}
	names := e.analysis.ParameterNames(callee)
	if len(names) == 0 {
		return e.arguments(arguments)
	}
	slots := make([]string, len(names))
	var extra []string
	position := 0
	last := -1
	for _, argument := range arguments {
		index := position
		if named, ok := argument.(*syntax.NamedArgument); ok {
			index = slices.Index(names, named.Name.Name)
		} else {
			position++
		}
		text := e.expression(argument, 0)
		if index < 0 || index >= len(slots) {
			extra = append(extra, text)
			continue
		}
		slots[index] = text
		last = max(last, index)
	}
	slots = slots[:last+1]
	for index, value := range slots {
		if value == "" {
			slots[index] = "undefined"
		}
	}
	return strings.Join(append(slots, extra...), ", ")
}
