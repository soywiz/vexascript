package jsemit

import (
	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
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
	default:
		return delegate.name + ".value"
	}
}

func (delegate variableDelegate) write(value string) string {
	switch delegate.kind {
	case analysis.FunctionDelegate:
		return delegate.name + "(" + value + ")"
	default:
		return delegate.name + ".value = " + value
	}
}
