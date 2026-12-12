package analysis

import "github.com/soywiz/vexascript/internal/syntax"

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
	var body *syntax.Block
	if call, ok := expression.(*syntax.Call); ok {
		if callee, ok := call.Callee.(*syntax.Identifier); ok {
			if binding := r.Bindings[callee]; binding != nil {
				if function, ok := binding.Declaration.(*syntax.Function); ok {
					body = function.Body
				}
			}
		}
	}
	if body != nil {
		for _, statement := range body.Body {
			if returned, ok := statement.(*syntax.Expression); ok && returned.Kind == syntax.ReturnStatement {
				tuple, _ := returned.Expression.(*syntax.Array)
				return tuple
			}
		}
	}
	return nil
}

func (r *Result) isDelegateGetter(expression syntax.Node) bool {
	if name, ok := expression.(*syntax.Identifier); ok {
		binding := r.Bindings[name]
		if binding == nil {
			return false
		}
		expression = binding.Declaration
		if variable, ok := expression.(*syntax.Variable); ok {
			expression = variable.Initializer
		}
	}
	switch callable := expression.(type) {
	case *syntax.Function:
		return len(callable.Parameters) == 0
	case *syntax.FunctionValue:
		return len(callable.Parameters) == 0
	case *syntax.Arrow:
		return len(callable.Parameters) == 0
	default:
		return false
	}
}
