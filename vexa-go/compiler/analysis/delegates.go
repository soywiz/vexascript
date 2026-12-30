package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// DelegateKind identifies how a delegate reads and writes its value.
type DelegateKind uint8

const (
	ObjectDelegate DelegateKind = iota
	FunctionDelegate
	ValueTupleDelegate
	FunctionTupleDelegate
)

func (r *Result) delegateKind(expression syntax.Node) DelegateKind {
	if tuple := r.delegateTuple(expression); tuple != nil && len(tuple.Elements) > 0 {
		if r.isDelegateGetter(tuple.Elements[0]) {
			return FunctionTupleDelegate
		}
		return ValueTupleDelegate
	}
	if r.isDelegateGetter(expression) {
		return FunctionDelegate
	}
	return ObjectDelegate
}

func (r *Result) delegateTuple(expression syntax.Node) *syntax.Array {
	if tuple, ok := expression.(*syntax.Array); ok {
		return tuple
	}
	if body := r.calledFunctionBody(expression); body != nil {
		for _, statement := range body.Body {
			if returned, ok := statement.(*syntax.Expression); ok && returned.Kind == syntax.ReturnStatement {
				tuple, _ := returned.Expression.(*syntax.Array)
				return tuple
			}
		}
	}
	return nil
}

func (r *Result) directCallReturn(expression syntax.Node) syntax.Node {
	return singleReturnValue(r.calledFunctionBody(expression))
}

func (r *Result) calledFunctionBody(expression syntax.Node) *syntax.Block {
	call, ok := expression.(*syntax.Call)
	if !ok {
		return nil
	}
	if callee, ok := call.Callee.(*syntax.Identifier); ok {
		if binding := r.Bindings[callee]; binding != nil {
			if function, ok := binding.Declaration.(*syntax.Function); ok {
				return function.Body
			}
		}
	}
	return nil
}

func singleReturnValue(body *syntax.Block) syntax.Node {
	if body == nil || len(body.Body) != 1 {
		return nil
	}
	if returned, ok := body.Body[0].(*syntax.Expression); ok && returned.Kind == syntax.ReturnStatement {
		return returned.Expression
	}
	return nil
}

func (r *Result) isDelegateGetter(expression syntax.Node) bool {
	parameters, _, callable := r.delegateCallable(expression)
	return callable && len(parameters) == 0
}

func (r *Result) delegateCallable(expression syntax.Node) ([]*syntax.Parameter, string, bool) {
	if name, ok := expression.(*syntax.Identifier); ok {
		binding := r.Bindings[name]
		if binding == nil {
			return nil, "", false
		}
		expression = binding.Declaration
		if variable, ok := expression.(*syntax.Variable); ok {
			expression = variable.Initializer
		}
	}
	switch callable := expression.(type) {
	case *syntax.Function:
		return callable.Parameters, typeName(callable.ReturnType, r.Types[singleReturnValue(callable.Body)]), true
	case *syntax.FunctionValue:
		return callable.Parameters, typeName(callable.ReturnType, r.Types[singleReturnValue(callable.Body)]), true
	case *syntax.Arrow:
		body := callable.Body
		if block, ok := body.(*syntax.Block); ok {
			body = singleReturnValue(block)
		}
		return callable.Parameters, typeName(callable.ReturnType, r.Types[body]), true
	default:
		return nil, "", false
	}
}

func (r *Result) delegateValueType(expression syntax.Node, scope *scope) string {
	if tuple := r.delegateTuple(expression); tuple != nil {
		return r.delegateTupleType(expression, tuple.Elements, scope)
	}
	if _, result, callable := r.delegateCallable(expression); callable {
		if result == "" {
			return "any"
		}
		return result
	}
	valueType := r.Types[expression]
	if valueType == "any" {
		if returned := r.directCallReturn(expression); returned != nil {
			valueType = r.Types[returned]
		}
	}
	if objectValue, property := strings.CutPrefix(valueType, "Property<"); property && strings.HasSuffix(objectValue, ">") {
		return strings.TrimSuffix(objectValue, ">")
	}
	if member := r.member(valueType, "value", r.expressionScope(expression, scope)); member != nil {
		if setterOnly(member) {
			r.addIssue(expression, CodeSemanticError, "Type '%s' is not a valid property delegate; property 'value' has no getter", valueType)
		}
		return member.Type
	}
	if member, found := r.expressionMember(expression, "value", scope, false); found {
		return member.resolvedName(make(map[aliasReference]bool))
	}
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "string", "boolean":
		r.addIssue(expression, CodeSemanticError, "Type '%s' is not a valid property delegate; expected a function, tuple, or object with a 'value' property", valueType)
	}
	return "any"
}

func (r *Result) delegateTupleType(expression syntax.Node, elements []syntax.Node, scope *scope) string {
	switch {
	case len(elements) == 0:
		r.addIssue(expression, CodeSemanticError, "Property delegate tuple must not be empty")
		return "any"
	case len(elements) > 2:
		r.addIssue(expression, CodeSemanticError, "Property delegate tuple must have 1 or 2 elements, got %d", len(elements))
		return "any"
	}
	result := r.Types[elements[0]]
	if result == "" {
		result = "any"
	}
	if _, inferred, callable := r.delegateCallable(elements[0]); callable && inferred != "" {
		result = inferred
	}
	if len(elements) == 2 && !r.skipTypeChecks {
		setter, _, callable := r.delegateCallable(elements[1])
		switch {
		case !callable:
			if actual := r.Types[elements[1]]; primitiveAssignmentType(actual) && actual != "unknown" {
				r.addIssue(expression, CodeSemanticError, "Second element of property delegate tuple must be a setter function, got '%s'", actual)
			}
		case len(setter) == 0:
			r.addIssue(expression, CodeSemanticError, "Setter function of property delegate tuple must have at least one parameter")
		default:
			expected := scope.annotationType(setter[0].TypeAnnotation, "any")
			if primitiveAssignmentType(result) && primitiveAssignmentType(expected) && !assignable(result, expected) {
				r.addIssue(expression, CodeSemanticError, "Getter type '%s' is not assignable to setter parameter type '%s'", result, expected)
			}
		}
	}
	return result
}

func (r *Result) checkPrimitiveDestructuring(binding, initializer syntax.Node, valueType string) {
	var kind string
	switch binding.(type) {
	case *syntax.ArrayBinding:
		kind = "array"
	case *syntax.ObjectBinding:
		kind = "object"
	default:
		return
	}
	if valueType == "any" {
		if returned := r.directCallReturn(initializer); returned != nil {
			valueType = r.Types[returned]
		}
	}
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "boolean":
		r.addIssue(binding, CodeSemanticError, "Type '%s' cannot be destructured with an %s binding pattern", valueType, kind)
	}
}
