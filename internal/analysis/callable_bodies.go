package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type callableContext struct {
	parameters []string
	result     string
}

func (r *Result) variableInitializer(node syntax.Node, annotation *syntax.Identifier, origin *scope) string {
	switch node.(type) {
	case *syntax.Arrow, *syntax.FunctionValue:
		if annotation != nil {
			parameters, result, callable := functionTypeParts(origin.resolveType(annotation.Name))
			if callable {
				context := callableContext{parameters, result}
				switch expression := node.(type) {
				case *syntax.Arrow:
					r.arrowBody(expression, origin, context)
				case *syntax.FunctionValue:
					r.functionValueBody(expression, origin, context)
				}
				r.Types[node] = "any"
				return "any"
			}
		}
	}
	return r.expression(node, origin)
}

func (context callableContext) bindParameters(r *Result, local *scope, parameters []*syntax.Parameter) {
	for index, parameter := range parameters {
		if index >= len(context.parameters) {
			break
		}
		if parameter.TypeAnnotation != nil {
			continue
		}
		_, expected, typed := strings.Cut(context.parameters[index], ":")
		if typed {
			r.bindPattern(parameter.Name, parameter, local, "parameter", strings.TrimSpace(expected))
		}
	}
}

func (r *Result) functionValueBody(node *syntax.FunctionValue, origin *scope, context callableContext) {
	local := r.parameterScope(node.Parameters, origin, false, nil, node.ReturnType)
	context.bindParameters(r, local, node.Parameters)
	if node.Name != nil {
		r.bind(local, node.Name, node, "function", typeName(node.ReturnType, "any"))
	}
	local.names["this"] = &Binding{Type: "any"}
	local.synchronous = node.Sync
	local.control.async = node.Async || node.Sync
	local.control.generator = node.Generator
	if context.result != "" {
		result := node.ReturnType
		if result == nil {
			result = &syntax.Identifier{Name: context.result}
		}
		r.callableBody(node.Body, node.Body, result, local, local.control.async, node.Generator, false)
		return
	}
	r.trackScope(node.Body, local)
	r.statements(node.Body.Body, local)
}

func (r *Result) arrowBody(node *syntax.Arrow, origin *scope, context callableContext) {
	local := r.parameterScope(node.Parameters, origin, false, nil, nil)
	context.bindParameters(r, local, node.Parameters)
	local.synchronous = node.Sync
	local.control.async = node.Async || node.Sync
	if body, ok := node.Body.(*syntax.Block); ok {
		if context.result != "" {
			result := &syntax.Identifier{Name: context.result}
			r.callableBody(body, node, result, local, local.control.async, false, false)
			return
		}
		r.trackScope(node.Body, local)
		r.statements(body.Body, local)
		return
	}
	r.trackScope(node.Body, local)
	value := r.expression(node.Body, local)
	expected := context.result
	if local.control.async {
		expected = awaitedType(expected)
	}
	if checkedReturnType(expected) && expected != "void" {
		r.checkReturnValue(node.Body, node.Body, value, returnContract{declared: context.result, value: expected, async: local.control.async})
	}
}
