package jsemit

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type variableDelegate struct {
	name string
	kind analysis.DelegateKind
}

func (e emitter) variableDelegate(node syntax.Node) (variableDelegate, bool) {
	if identifier, ok := node.(*syntax.Identifier); ok {
		if binding := e.bindings[identifier]; binding != nil && binding.Kind == "delegate" {
			declaration := binding.Declaration.(*syntax.Variable)
			return variableDelegate{"__$delegate_" + identifier.Name, e.delegates[declaration]}, true
		}
	}
	return variableDelegate{}, false
}

func (delegate variableDelegate) read() string {
	switch delegate.kind {
	case analysis.FunctionDelegate:
		return delegate.name + "()"
	case analysis.ValueTupleDelegate:
		return delegate.name + "[0]"
	case analysis.FunctionTupleDelegate:
		return delegate.name + "[0]()"
	default:
		return delegate.name + ".value"
	}
}

func (delegate variableDelegate) write(value string) string {
	switch delegate.kind {
	case analysis.FunctionDelegate:
		return delegate.name + "(" + value + ")"
	case analysis.ValueTupleDelegate, analysis.FunctionTupleDelegate:
		return delegate.name + "[1](" + value + ")"
	default:
		return delegate.name + ".value = " + value
	}
}

func (e emitter) delegateWrite(node syntax.Node, delegate variableDelegate) string {
	return e.withAssignmentTemps(func(scope emitter) string {
		return scope.setterWrite(node, delegate.read(), delegate.write)
	})
}
