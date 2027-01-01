package jsemit

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) block(nodes []syntax.Node) string {
	e = e.withGeneratedSymbolScope()
	body := make([]string, 0, len(nodes))
	for i, child := range nodes {
		// Reserve the slot before emitting any nested blocks to keep source order.
		var slot int
		if e.blockStatements != nil {
			slot = len(*e.blockStatements)
			*e.blockStatements = append(*e.blockStatements, emittedStatement{statement: child})
		}
		if deferred, ok := child.(*syntax.Expression); ok && deferred.Kind == syntax.DeferStatement {
			statement := e.expression(deferred.Expression, 0) + ";"
			after := "try " + e.block(nodes[i+1:]) + " finally {\n" + statement + "\n}"
			if e.blockStatements != nil {
				(*e.blockStatements)[slot].emitted = after
				*e.blockStatements = append(*e.blockStatements, emittedStatement{statement: child, emitted: statement})
			}
			body = append(body, after)
			break
		}
		if code := e.statement(child); code != "" {
			if e.blockStatements != nil {
				(*e.blockStatements)[slot].emitted = code
			}
			body = append(body, code)
		}
	}
	if len(body) == 0 {
		return "{}"
	}
	return "{\n" + strings.Join(body, "\n") + "\n}"
}

func (e emitter) try(node *syntax.Try) string {
	code := "try " + e.statement(node.TryBlock)
	if clause := node.CatchClause; clause != nil {
		code += " catch"
		if clause.Parameter != nil {
			code += " (" + e.binding(clause.Parameter) + ")"
		}
		code += " " + e.statement(clause.Body)
	}
	if node.FinallyBlock != nil {
		code += " finally " + e.statement(node.FinallyBlock)
	}
	return code
}

func (e emitter) forLoop(node *syntax.ForLoop) string {
	optional := func(n syntax.Node) string {
		if n == nil {
			return ""
		}
		if variable, ok := n.(*syntax.Variable); ok {
			return strings.TrimSuffix(e.statement(variable), ";")
		}
		if sequence, ok := n.(*syntax.Comma); ok {
			parts := make([]string, len(sequence.Expressions))
			for index, expression := range sequence.Expressions {
				parts[index] = e.expression(expression, syntax.Precedence("=")+1)
			}
			return strings.Join(parts, ", ")
		}
		return e.expression(n, 0)
	}
	return "for (" + optional(node.Initializer) + "; " + optional(node.Condition) + "; " +
		optional(node.Update) + ") " + e.statement(node.Body)
}
