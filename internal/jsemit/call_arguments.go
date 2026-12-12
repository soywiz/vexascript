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
	names := e.parameterNames(callee)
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

func (e emitter) parameterNames(callee syntax.Node) []string {
	var identifier *syntax.Identifier
	switch node := callee.(type) {
	case *syntax.Identifier:
		identifier = node
	case *syntax.Member:
		if !node.Computed {
			identifier, _ = node.Property.(*syntax.Identifier)
		}
	}
	binding := e.bindings[identifier]
	if binding == nil {
		return nil
	}
	var parameters []*syntax.Parameter
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		parameters = node.Parameters
	case *syntax.Method:
		parameters = node.Parameters
	case *syntax.Class:
		if node.PrimaryParameters != nil {
			names := make([]string, len(node.PrimaryParameters))
			for index, parameter := range node.PrimaryParameters {
				names[index] = parameter.Name.Name
			}
			return names
		}
		for _, member := range node.Members {
			if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
				parameters = method.Parameters
				break
			}
		}
	}
	names := make([]string, len(parameters))
	for index, parameter := range parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok {
			names[index] = name.Name
		}
	}
	return names
}
