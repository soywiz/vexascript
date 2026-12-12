package syntax

import "github.com/soywiz/vexascript/internal/lexer"

func (p *parser) braceExpression(start lexer.Position) Node {
	if p.is("}") || p.is("...") {
		return p.object(start)
	}
	if p.hasBraceParameters() {
		parameters := make([]*Parameter, 0)
		for !p.take("->") {
			name := p.identifier()
			parameters = append(parameters, &Parameter{Base: p.location(FunctionParameter, name.Range.Start), Name: name})
			if !p.take(",") {
				p.expect("->")
				break
			}
		}
		return p.braceLambda(start, parameters, false)
	}

	current := p.peek()
	next := p.tokens[min(p.index+1, len(p.tokens)-1)]
	if current.Kind == lexer.String || current.Kind == lexer.Number || p.is("[") ||
		current.Kind == lexer.Identifier && next.Kind == lexer.Symbol &&
			(next.Value.String() == ":" || next.Value.String() == "," || next.Value.String() == "}") {
		return p.object(start)
	}
	it := &Identifier{Base{Kind: IdentifierKind, Range: lexer.Range{Start: start, End: start}}, "it"}
	parameter := &Parameter{Base: p.location(FunctionParameter, start), Name: it}
	return p.braceLambda(start, []*Parameter{parameter}, true)
}

func (p *parser) hasBraceParameters() bool {
	if p.is("->") {
		return true
	}
	for i := p.index; i+1 < len(p.tokens); i += 2 {
		if p.tokens[i].Kind != lexer.Identifier || p.tokens[i+1].Kind != lexer.Symbol {
			return false
		}
		switch p.tokens[i+1].Value.String() {
		case "->":
			return true
		case ",":
			continue
		default:
			return false
		}
	}
	return false
}

func (p *parser) braceLambda(start lexer.Position, parameters []*Parameter, implicit bool) *Arrow {
	body := p.blockContents(start)
	if len(body.Body) == 1 {
		if expr, ok := body.Body[0].(*Expression); ok && expr.Kind == ExpressionStatement {
			return &Arrow{p.location(ArrowFunctionExpression, start), parameters, false, expr.Expression, implicit}
		}
	}
	if len(body.Body) > 0 {
		last := len(body.Body) - 1
		if expr, ok := body.Body[last].(*Expression); ok && expr.Kind == ExpressionStatement {
			expr.Kind = ReturnStatement
		}
	}
	return &Arrow{p.location(ArrowFunctionExpression, start), parameters, false, body, implicit}
}

func (p *parser) trailingLambda() *Arrow {
	start := p.position()
	p.expect("{")
	it := &Identifier{Base{Kind: IdentifierKind, Range: lexer.Range{Start: start, End: start}}, "it"}
	parameter := &Parameter{Base: p.location(FunctionParameter, start), Name: it}
	return p.braceLambda(start, []*Parameter{parameter}, true)
}
