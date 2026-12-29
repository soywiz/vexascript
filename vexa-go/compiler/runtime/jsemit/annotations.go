package jsemit

import (
	"regexp"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func annotatedName(declaration syntax.Node, fallback string) string {
	if node, ok := declaration.(interface{ JavaScriptName() *string }); ok {
		if name := node.JavaScriptName(); name != nil {
			return *name
		}
	}
	return fallback
}

func (e emitter) bindingName(identifier *syntax.Identifier) string {
	if binding := e.bindings[identifier]; binding != nil {
		return annotatedName(binding.Declaration, identifier.Name)
	}
	return identifier.Name
}

func (e emitter) inlineCall(call *syntax.Call) (string, bool) {
	callee, ok := call.Callee.(*syntax.Identifier)
	if !ok || call.Optional {
		return "", false
	}
	binding := e.bindings[callee]
	if binding == nil {
		return "", false
	}
	function, ok := binding.Declaration.(*syntax.Function)
	if !ok || function.JSInline == nil {
		return "", false
	}

	result := *function.JSInline
	for index, parameter := range function.Parameters {
		name, ok := parameter.Name.(*syntax.Identifier)
		if !ok {
			continue
		}
		argument := parameter.DefaultValue
		if index < len(call.Args) {
			argument = call.Args[index]
		}
		replacement := "undefined"
		if argument != nil {
			replacement = "(" + e.expression(argument, 0) + ")"
		}
		pattern := regexp.MustCompile(`\b` + regexp.QuoteMeta(name.Name) + `\b`)
		result = pattern.ReplaceAllLiteralString(result, replacement)
	}
	return result, true
}

func (e emitter) functionName(function *syntax.Function) string {
	name := e.analysis.OverloadedFunctions[function]
	if name == "" {
		name = function.RuntimeName()
	}
	return annotatedName(function, name)
}
