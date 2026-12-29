package analysis

import (
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func callableResult(result string, async, generator bool) string {
	if predicateResult(result) != "" {
		result = "boolean"
	}
	if generator {
		name, _ := typeReference(result)
		if async {
			switch name {
			case "AsyncGenerator", "AsyncIterable", "AsyncIterableIterator", "AsyncIterator", "AsyncIteratorObject":
				return result
			}
			return "AsyncGenerator<" + result + ">"
		}
		switch name {
		case "Generator", "Iterable", "Iterator", "IteratorObject", "IterableIterator":
			return result
		}
		return "Generator<" + result + ">"
	}
	if async {
		return "Promise<" + awaitedUtilityType(result) + ">"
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
	// A union after the arrow belongs to the return type, not to the callable.
	_, function := splitReceiverFunctionType(value)
	if _, _, callable := functionTypeParts(function); callable {
		return value
	}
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

func (r *Result) promiseMethodSignature(member *syntax.Member, caller *scope) (genericSignature, *scope) {
	property, ok := member.Property.(*syntax.Identifier)
	if !ok || member.Computed {
		return genericSignature{}, nil
	}
	receiver, params := typeReference(r.receiverTypeWithArguments(member.Object))
	switch property.Name {
	case "then", "catch", "finally":
		if receiver != "Promise" || len(params) != 1 {
			return genericSignature{}, nil
		}
	case "all", "allSettled":
		id, ok := member.Object.(*syntax.Identifier)
		if !ok || r.Bindings[id] != standardGlobals().names["Promise"] {
			return genericSignature{}, nil
		}
		receiver = "PromiseConstructor"
	default:
		return genericSignature{}, nil
	}
	for _, iface := range runtimeInterfaceDeclarations(receiver) {
		for _, entry := range iface.Members {
			method, ok := entry.(*syntax.InterfaceMethod)
			if !ok || method.Name.Name != property.Name || method.ReturnType == nil {
				continue
			}
			origin := caller.child()
			origin.arguments = make(map[string]typeMember)
			for index, parameter := range iface.TypeParameters {
				if index < len(params) {
					origin.arguments[parameter.Name.Name] = typeMember{name: params[index], scope: caller}
				}
			}
			return genericSignatureOf(method), origin
		}
	}
	return genericSignature{}, nil
}

func (r *Result) promiseMethodResult(call *syntax.Call, caller *scope) (string, bool) {
	member, ok := call.Callee.(*syntax.Member)
	if !ok {
		return "", false
	}
	_, owner := r.promiseMethodSignature(member, caller)
	if owner == nil {
		return "", false
	}
	name := member.Property.(*syntax.Identifier).Name
	if name == "all" || name == "allSettled" {
		if len(call.Args) == 0 {
			return "", false
		}
		valueType := awaitedUtilityType
		if name == "allSettled" {
			valueType = func(value string) string { return promiseSettledType(awaitedUtilityType(value)) }
		}
		argument := r.Types[call.Args[0]]
		entries, tuple := tupleElements(argument)
		if literal, ok := call.Args[0].(*syntax.Array); ok {
			entries = make([]string, len(literal.Elements))
			for index, value := range literal.Elements {
				entries[index] = r.Types[value]
			}
			tuple = true
		}
		if tuple {
			for index, value := range entries {
				entries[index] = valueType(value)
			}
			return "Promise<[" + strings.Join(entries, ", ") + "]>", true
		}
		if element, _ := iterableElement(argument); element != "" {
			return "Promise<" + arrayTypeName(valueType(element), false) + ">", true
		}
		return "", false
	}
	result := awaitedType(r.receiverTypeWithArguments(member.Object))
	switch name {
	case "then":
		if len(call.Args) > 0 {
			if callback := r.promiseCallbackResult(call.Args[0], caller); callback != "" && callback != "any" && callback != "unknown" {
				result = callback
			}
		}
		if len(call.Args) > 1 {
			if rejected := r.promiseCallbackResult(call.Args[1], caller); rejected != "" {
				result = joinedTypeUnion([]string{result, rejected})
			}
		}
	case "catch":
		if len(call.Args) > 0 {
			if rejected := r.promiseCallbackResult(call.Args[0], caller); rejected != "" {
				result = joinedTypeUnion([]string{result, rejected})
			}
		}
	}
	return "Promise<" + result + ">", true
}

func (r *Result) promiseCallbackResult(argument syntax.Node, caller *scope) string {
	if callback, ok := argument.(*syntax.Arrow); ok {
		if _, block := callback.Body.(*syntax.Block); !block && callback.ReturnType == nil {
			return awaitedUtilityType(r.Types[callback.Body])
		}
	}
	value := r.inferenceType(argument, caller)
	if signature, known := callableValueSignature(value); known {
		return awaitedUtilityType(typeName(signature.returnType, "unknown"))
	}
	return ""
}

var settledTypeAlias = sync.OnceValue(func() *syntax.TypeAlias {
	_, tail, known := strings.Cut(vexascript.ECMAScriptDeclarations, "\ntype PromiseSettledResult")
	if !known {
		return nil
	}
	declaration, _, _ := strings.Cut(tail, "\n")
	program := syntax.ParseDeclarations("type PromiseSettledResult" + declaration)
	if program != nil && len(program.Body) == 1 {
		alias, _ := program.Body[0].(*syntax.TypeAlias)
		return alias
	}
	return nil
})

func promiseSettledType(value string) string {
	alias := settledTypeAlias()
	if alias == nil || len(alias.TypeParameters) != 1 {
		return "PromiseSettledResult<" + value + ">"
	}
	return substituteTypeNames(alias.TargetType.Name, map[string]string{alias.TypeParameters[0].Name.Name: value})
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
	if r.scopedBindings != nil {
		expected := value
		if len(explicit) > 0 {
			expected = scope.annotationType(explicit[0], "unknown")
		}
		if expected == "" {
			expected = "unknown"
		}
		if binding != nil && parameters[0].TypeAnnotation == nil {
			binding.Type = "(arg1: " + expected + ") => void"
		}
		if len(parameters) > 1 && parameters[1].TypeAnnotation == nil {
			if reject, ok := parameters[1].Name.(*syntax.Identifier); ok {
				if binding := r.Bindings[reject]; binding != nil {
					binding.Type = "(arg1: Error) => void"
				}
			}
		}
	}
	if len(explicit) > 0 {
		return ""
	}
	return value
}

func (r *Result) validatePromiseResolutions(calls []*syntax.Call, explicit []*syntax.Identifier, scope *scope, inferred string) {
	parameter := &syntax.Parameter{Name: &syntax.Identifier{Name: "arg1"}}
	if len(explicit) > 0 {
		parameter.TypeAnnotation = explicit[0]
	} else if inferred != "" {
		parameter.TypeAnnotation = &syntax.Identifier{Name: inferred}
	}
	for _, call := range calls {
		r.validateCallArguments(call.Args, call.Callee.(*syntax.Identifier), []*syntax.Parameter{parameter}, scope, scope)
	}
}
