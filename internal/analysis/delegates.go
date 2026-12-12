package analysis

import "github.com/soywiz/vexascript/internal/syntax"

// DelegateKind identifies how a delegate reads and writes its value.
type DelegateKind uint8

const (
	ObjectDelegate DelegateKind = iota
	FunctionDelegate
)

func (r *Result) delegateKind(expression syntax.Node) DelegateKind {
	if r.isDelegateGetter(expression) {
		return FunctionDelegate
	}
	return ObjectDelegate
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
