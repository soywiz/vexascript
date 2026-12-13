package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type callableContext struct {
	parameters        []string
	result            string
	receiver          string
	callable          bool
	unknownParameters bool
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
	if expected.method != nil {
		expected.name = fieldContractMember(typeField{member: expected}).label()
	}
	receiver, function := splitReceiverFunctionType(expected.scope.resolveType(assertedNonNullType(expected.name)))
	parameters, result, callable := functionTypeParts(function)
	if result == "unknown" || result == "any" {
		result = ""
	}
	return callableContext{parameters: parameters, result: result, receiver: receiver, callable: callable, unknownParameters: expected.name == "unknown"}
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
		if split := topLevelTypeIndex(expected, ":"); split >= 0 {
			expected = strings.TrimSpace(expected[split+1:])
		}
		r.bindPattern(parameter.Name, parameter, local, "parameter", expected)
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
	local := r.parameterScope(node.Parameters, origin, false, nil, node.ReturnType)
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
				inferred = r.returnValueType(node.Body, value)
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
