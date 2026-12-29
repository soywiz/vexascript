package jsemit

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
	slots := make([]int, len(names))
	for i := range slots {
		slots[i] = -1
	}
	var extra []int
	texts := make([]string, len(arguments))
	position, last := 0, -1
	canReorder := true
	for i, argument := range arguments {
		index := position
		if named, ok := argument.(*syntax.NamedArgument); ok {
			index = slices.Index(names, named.Name.Name)
			argument = named.Value
		} else {
			position++
		}
		if _, literal := argument.(*syntax.Literal); !literal {
			canReorder = false
		}
		texts[i] = e.expression(argument, syntax.Precedence("="))
		if index < 0 || index >= len(slots) {
			extra = append(extra, i)
			continue
		}
		slots[index] = i
		last = max(last, index)
	}
	order := append(slots[:last+1], extra...)
	// Evaluate arguments in the caller before permuting values with side effects.
	permute := false
	next := 0
	for _, index := range order {
		if index >= 0 {
			permute = permute || index != next
			next++
		}
	}
	values := make([]string, len(order))
	for i, index := range order {
		switch {
		case index < 0:
			values[i] = "undefined"
		case permute && !canReorder:
			values[i] = "$$args[" + strconv.Itoa(index) + "]"
		default:
			values[i] = texts[index]
		}
	}
	result := strings.Join(values, ", ")
	if permute && !canReorder {
		return "...((...$$args) => [" + result + "])(" + strings.Join(texts, ", ") + ")"
	}
	return result
}
