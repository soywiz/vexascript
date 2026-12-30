package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type callableContext struct {
	parameters        []contextualParameter
	result            string
	receiver          string
	callable          bool
	unknownParameters bool
}

type contextualParameter struct {
	valueType string
	member    typeMember
}

func (r *Result) variableInitializer(node syntax.Node, annotation *syntax.Identifier, origin *scope) string {
	var expected typeMember
	if annotation != nil {
		expected = typeMember{name: annotation.Name, scope: origin}
	}
	return r.expressionInContext(node, origin, false, expected)
}

func callableContextFor(expected typeMember) callableContext {
	if expected.scope == nil {
		return callableContext{}
	}
	name := expected.name
	if expected.method != nil {
		name = fieldContractMember(typeField{member: expected}).label()
	}
	receiver, function := splitReceiverFunctionType(expected.scope.resolveType(assertedNonNullType(name)))
	parameters, result, callable := functionTypeParts(function)
	if !callable && expected.method == nil {
		if signature, found := expected.at("call", make(map[aliasReference]bool)); found && signature.method != nil {
			return callableContextFor(signature)
		}
	}
	if slices.ContainsFunc(splitTypeList(awaitedUtilityType(result), '|'), func(member string) bool {
		return member == "unknown" || member == "any"
	}) {
		result = ""
	}
	context := callableContext{result: result, receiver: receiver, callable: callable, unknownParameters: expected.name == "unknown"}
	parameters = valueParameters(parameters)
	if len(parameters) == 0 {
		return context
	}
	context.parameters = make([]contextualParameter, len(parameters))
	for index, parameter := range parameters {
		context.parameters[index].valueType = contextualParameterType(parameter)
	}
	declared, origin := expected.callableParameters(make(map[aliasReference]bool))
	if declared = valueParameters(declared); len(declared) == len(parameters) {
		for index, parameter := range declared {
			annotation := contextualParameterType(parameter)
			context.parameters[index].member = origin.scopedArgument(annotation, make(map[aliasReference]bool))
		}
	}
	return context
}

// A TypeScript-style leading this parameter describes the receiver and is not passed positionally.
func valueParameters(parameters []string) []string {
	if len(parameters) > 0 {
		name, _, _ := strings.Cut(parameters[0], ":")
		if strings.TrimSpace(name) == "this" {
			return parameters[1:]
		}
	}
	return parameters
}

func contextualParameterType(parameter string) string {
	if colon := topLevelTypeIndex(parameter, ":"); colon >= 0 {
		return strings.TrimSpace(parameter[colon+1:])
	}
	return parameter
}

// callableParameters follows aliases and indexed method types without erasing
// the declaration scopes behind contextual parameter types.
func (member typeMember) callableParameters(seen map[aliasReference]bool) ([]string, *scope) {
	if member.method != nil {
		parameters := genericSignatureOf(member.method).parameters
		annotations := make([]string, len(parameters))
		for index, parameter := range parameters {
			annotations[index] = typeName(parameter.TypeAnnotation, "unknown")
		}
		return annotations, member.scope
	}
	member.name = assertedNonNullType(member.name)
	_, function := splitReceiverFunctionType(member.name)
	if parameters, _, known := functionTypeParts(function); known {
		return parameters, member.scope
	}
	if indexed, known := member.scope.indexedTypeMember(member.name, seen); known && indexed != member {
		return indexed.callableParameters(seen)
	}
	base, arguments := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, known := owner.aliasAt(base)
		if !known || alias.object != nil {
			continue
		}
		origin, valid := alias.specialize(member.scope, arguments, seen)
		if !valid {
			continue
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			return nil, nil
		}
		seen[reference] = true
		return (typeMember{name: alias.target, scope: origin}).callableParameters(seen)
	}
	return nil, nil
}

func (context callableContext) bindParameters(r *Result, local *scope, parameters []*syntax.Parameter) {
	for index, parameter := range parameters {
		if parameter.TypeAnnotation != nil {
			continue
		}
		if index >= len(context.parameters) {
			if context.unknownParameters {
				r.bindPattern(parameter.Name, parameter, local, "parameter", "unknown")
			}
			continue
		}
		expected := context.parameters[index]
		r.bindPattern(parameter.Name, parameter, local, "parameter", expected.valueType)
		if identifier, ok := parameter.Name.(*syntax.Identifier); ok {
			r.Bindings[identifier].member = expected.member
		}
	}
}

func (r *Result) checkAccessorArity(kind, name string, key syntax.Node, parameters []*syntax.Parameter) {
	arity := len(syntax.ValueParameters(parameters))
	if kind == "get" && arity != 0 {
		r.addIssue(key, CodeSemanticError, "Getter '%s' cannot declare parameters", name)
	}
	if kind == "set" && arity != 1 {
		r.addIssue(key, CodeSemanticError, "Setter '%s' must declare exactly one parameter", name)
	}
}

func (r *Result) functionValueBody(node *syntax.FunctionValue, origin *scope, context callableContext) {
	local := r.parameterScope(node.Parameters, origin, false, node.TypeParameters, node.ReturnType)
	local.hasArguments = true
	context.bindParameters(r, local, syntax.ValueParameters(node.Parameters))
	if node.Name != nil {
		r.bind(local, node.Name, node, "function", typeName(node.ReturnType, "any"))
	}
	if local.names["this"] == nil {
		local.names["this"] = &Binding{Type: "any"}
	}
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
	local := r.parameterScope(node.Parameters, origin, false, node.TypeParameters, node.ReturnType)
	context.bindParameters(r, local, node.Parameters)
	local.synchronous = node.Sync
	local.control.async = node.Async || node.Sync
	result := typeName(node.ReturnType, context.result)
	if body, ok := node.Body.(*syntax.Block); ok {
		if result != "" {
			r.callableBody(body, node, &syntax.Identifier{Name: result}, local, local.control.async, false, false)
		} else {
			inference := &returnInference{}
			local.returns.inferred = inference
			r.trackScope(body, local)
			r.statements(body.Body, local)
			result = inference.result(local.control.async)
		}
	} else {
		r.trackScope(node.Body, local)
		value := r.expression(node.Body, local)
		if result != "" {
			expected := result
			if local.control.async {
				expected = awaitedType(expected)
			}
			if checkedReturnType(expected) && expected != "void" {
				r.checkReturnValue(node.Body, node.Body, value, returnContract{declared: result, value: expected, async: local.control.async})
			}
		} else {
			inferred := value
			if _, array := node.Body.(*syntax.Array); !array {
				inferred = r.returnValueType(node.Body, value, "")
			}
			result = callableResult(inferred, local.control.async, false)
		}
	}
	parameters := make([]*syntax.Parameter, len(node.Parameters))
	for i, parameter := range node.Parameters {
		field := *parameter
		if field.TypeAnnotation == nil {
			if name, ok := field.Name.(*syntax.Identifier); ok {
				if binding := local.lookup(name.Name); binding != nil {
					field.TypeAnnotation = &syntax.Identifier{Name: binding.Type}
				}
			}
		}
		parameters[i] = &field
	}
	contract := contractMember{
		method: true, parameters: parameters,
		typeRef: typeMember{name: result, scope: local},
	}
	r.typeMembers[node] = typeMember{name: contract.label(), scope: origin}
}

// InferredReturnType summarizes the explicit returns used by editor hints and actions.
func (r *Result) InferredReturnType(body *syntax.Block, unwrapAsync bool) string {
	if body == nil {
		return ""
	}
	var types []string
	var visit func(syntax.Node)
	visit = func(statement syntax.Node) {
		switch n := statement.(type) {
		case *syntax.Expression:
			if n.Kind != syntax.ReturnStatement {
				return
			}
			typ := "undefined"
			if n.Expression != nil {
				typ = r.Types[n.Expression]
			}
			if typ != "" && typ != "any" && typ != "unknown" {
				if unwrapAsync {
					typ = awaitedUtilityType(typ)
				}
				types = append(types, typ)
			}
		case *syntax.Block:
			for _, child := range n.Body {
				visit(child)
			}
		case *syntax.If:
			visit(n.ThenBranch)
			visit(n.ElseBranch)
		}
	}
	for _, statement := range body.Body {
		visit(statement)
	}
	return joinedTypeUnion(types)
}
