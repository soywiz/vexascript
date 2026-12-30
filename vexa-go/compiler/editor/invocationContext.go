package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type invocationContext struct {
	node            syntax.Node
	callee          syntax.Node
	arguments       []syntax.Node
	activeParameter int
}

func invocationContextForNode(node syntax.Node, p Position) *invocationContext {
	var callee syntax.Node
	var args []syntax.Node
	switch n := node.(type) {
	case *syntax.Call:
		callee, args = n.Callee, n.Args
	case *syntax.New:
		callee, args = n.Callee, n.Args
	case *syntax.AnnotationApplication:
		callee, args = n.Name, n.Args
	case *syntax.Class:
		if !baseConstructorInvocation(n, p) {
			return nil
		}
		callee, args = n.ExtendsType, n.ExtendsArguments
	default:
		return nil
	}
	if compare(p, LSPRange(callee).End) <= 0 || compare(p, LSPRange(node).End) >= 0 {
		return nil
	}
	for _, arg := range args {
		if named, ok := arg.(*syntax.NamedArgument); ok {
			arg = named.Value
		}
		switch fn := arg.(type) {
		case *syntax.Arrow:
			if fn.Body != nil && LSPRange(fn.Body).contains(p) {
				return nil
			}
		case *syntax.Function:
			if fn.Body != nil && LSPRange(fn.Body).contains(p) {
				return nil
			}
		}
	}
	return &invocationContext{node: node, callee: callee, arguments: args}
}

func (d *Document) findInvocationContext(p Position) *invocationContext {
	var best *invocationContext
	d.walkAtWithAnnotations(p, func(node syntax.Node) {
		if candidate := invocationContextForNode(node, p); candidate != nil {
			best = candidate
		}
	})
	if best != nil {
		best.activeParameter = d.argumentIndexAtPosition(best.arguments, p)
	}
	return best
}

func (context *invocationContext) binding(d *Document) *analysis.Binding {
	var id *syntax.Identifier
	switch callee := context.callee.(type) {
	case *syntax.Identifier:
		id = callee
	case *syntax.Member:
		id, _ = callee.Property.(*syntax.Identifier)
	}
	return d.Analysis.Bindings[id]
}

func (context *invocationContext) argumentParameterIndex(parameters []ParameterInformation) int {
	if context.activeParameter < len(context.arguments) {
		if named, ok := context.arguments[context.activeParameter].(*syntax.NamedArgument); ok {
			for i, parameter := range parameters {
				name, _, _ := strings.Cut(parameter.Label, ":")
				name = strings.TrimSuffix(name, "?")
				name = strings.TrimPrefix(name, "...")
				name = strings.TrimPrefix(name, "const ")
				name = strings.TrimPrefix(name, "var ")
				if name == named.Name.Name {
					return i
				}
			}
		}
	}
	return context.activeParameter
}

func (context *invocationContext) activeParameterForSignature(signature Signature) int {
	return min(context.argumentParameterIndex(signature.Parameters), max(0, len(signature.Parameters)-1))
}

func (d *Document) argumentIndexAtPosition(arguments []syntax.Node, p Position) int {
	for i, argument := range arguments {
		end := LSPRange(argument).End
		if compare(p, end) <= 0 {
			return i
		}
		if i+1 < len(arguments) && compare(p, LSPRange(arguments[i+1]).Start) >= 0 {
			continue
		}
		start, offset := byteOffset(d.Source, end), byteOffset(d.Source, p)
		if start <= offset {
			tokens, err := lexer.Tokenize(d.Source[start:offset], lexer.Options{})
			if err == nil && len(tokens) == 2 && tokens[0].Kind == lexer.Symbol && tokens[0].Value.String() == "," {
				return i + 1
			}
		}
		return i
	}
	return len(arguments)
}
