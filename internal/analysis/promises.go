package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func callableResult(result string, async, generator bool) string {
	if generator {
		name, _ := typeReference(result)
		if async {
			switch name {
			case "AsyncGenerator", "AsyncIterator", "AsyncIteratorObject":
				return result
			}
			return "AsyncGenerator<" + result + ">"
		}
		switch name {
		case "Generator", "Iterator", "IteratorObject", "IterableIterator":
			return result
		}
		return "Generator<" + result + ">"
	}
	if async && result == awaitedType(result) {
		return "Promise<" + result + ">"
	}
	return result
}

func awaitedType(value string) string {
	for {
		inner, promise := strings.CutPrefix(value, "Promise<")
		if !promise || !strings.HasSuffix(inner, ">") {
			return value
		}
		value = strings.TrimSuffix(inner, ">")
	}
}

func joinedTypeUnion(values []string) string {
	var result []string
	for _, value := range values {
		for _, member := range splitTypeList(value, '|') {
			if !slices.Contains(result, member) {
				result = append(result, member)
			}
		}
	}
	return strings.Join(result, " | ")
}

func assertedNonNullType(value string) string {
	value = strings.TrimSuffix(value, "?")
	if members := splitTypeList(value, '|'); len(members) > 1 {
		members = slices.DeleteFunc(members, func(member string) bool { return !keepsNonNullish(member) })
		if len(members) == 0 {
			return "never"
		}
		return strings.Join(members, " | ")
	}
	return value
}

func (r *Result) standardPromiseCall(call *syntax.Call, scope *scope) (string, bool) {
	member, ok := call.Callee.(*syntax.Member)
	if !ok || member.Computed {
		return "", false
	}
	receiver, ok := member.Object.(*syntax.Identifier)
	if !ok || r.Bindings[receiver] != standardGlobals().names["Promise"] {
		return "", false
	}
	property, ok := member.Property.(*syntax.Identifier)
	if !ok {
		return "", false
	}
	switch property.Name {
	case "resolve":
		value := "void"
		if len(call.TypeArguments) > 0 {
			value = scope.annotationType(call.TypeArguments[0], "any")
		} else if len(call.Args) > 0 {
			value = r.Types[call.Args[0]]
		}
		return "Promise<" + awaitedUtilityType(value) + ">", true
	case "reject":
		value := "never"
		if len(call.TypeArguments) > 0 {
			value = scope.annotationType(call.TypeArguments[0], "any")
		}
		return "Promise<" + value + ">", true
	}
	return "", false
}

func (r *Result) standardPromiseConstruction(callee syntax.Node, arguments []syntax.Node, explicit []*syntax.Identifier, scope *scope) (string, bool) {
	name, identifier := callee.(*syntax.Identifier)
	if !identifier {
		return "", false
	}
	binding := standardGlobals().names["Promise"]
	if binding == nil || binding.constructor == nil || r.Bindings[name] != binding {
		return "", false
	}
	if !r.skipTypeChecks {
		r.validateCallArguments(arguments, name, binding.constructor.Parameters, scope, scope)
	}
	value := "any"
	if len(explicit) > 0 {
		value = scope.annotationType(explicit[0], "any")
	}
	if len(arguments) > 0 {
		if resolved := r.promiseExecutorResolution(arguments[0], explicit, scope); resolved != "" {
			value = resolved
		}
	}
	return "Promise<" + value + ">", true
}

func (r *Result) promiseExecutorResolution(executor syntax.Node, explicit []*syntax.Identifier, scope *scope) string {
	var parameters []*syntax.Parameter
	var body syntax.Node
	switch function := executor.(type) {
	case *syntax.Arrow:
		parameters, body = function.Parameters, function.Body
	case *syntax.FunctionValue:
		parameters, body = function.Parameters, function.Body
	}
	if len(parameters) == 0 {
		return ""
	}
	resolver, ok := parameters[0].Name.(*syntax.Identifier)
	if !ok {
		return ""
	}
	binding := r.Bindings[resolver]
	var submissions []string
	var calls []*syntax.Call
	syntax.Walk(body, func(node syntax.Node) {
		call, ok := node.(*syntax.Call)
		if !ok {
			return
		}
		name, ok := call.Callee.(*syntax.Identifier)
		if !ok || r.Bindings[name] != binding {
			return
		}
		calls = append(calls, call)
		if len(call.Args) > 0 {
			submissions = append(submissions, r.Types[call.Args[0]])
		}
	})
	value := joinedTypeUnion(submissions)
	if !r.skipTypeChecks {
		r.validatePromiseResolutions(calls, explicit, scope, value)
	}
	if len(explicit) > 0 {
		return ""
	}
	return value
}

func (r *Result) validatePromiseResolutions(calls []*syntax.Call, explicit []*syntax.Identifier, scope *scope, inferred string) {
	parameter := &syntax.Parameter{Name: &syntax.Identifier{Name: "arg1"}}
	passes := 1
	if len(explicit) > 0 {
		parameter.TypeAnnotation = explicit[0]
	} else if inferred != "" {
		// Inference checks the callback first, and then checks it again with
		// the result of the executor's resolve calls as its contextual type.
		passes = 2
	}
	for pass := range passes {
		if pass == 1 {
			parameter.TypeAnnotation = &syntax.Identifier{Name: inferred}
		}
		for _, call := range calls {
			r.validateCallArguments(call.Args, call.Callee.(*syntax.Identifier), []*syntax.Parameter{parameter}, scope, scope)
		}
	}
}

type promiseReturnInference struct {
	result     string
	incomplete bool
}

func (inference *promiseReturnInference) observe(value string) {
	if awaitedType(value) == value {
		inference.incomplete = true
		return
	}
	if inference.result == "" || value == inference.result {
		inference.result = value
	} else {
		inference.result = "Promise<any>"
	}
}
