package syntax

import "github.com/soywiz/vexascript/internal/lexer"

func (p *parser) braceExpression(start lexer.Position) Node {
	if p.is("}") || p.is("...") || p.objectMethodModifier() != "" {
		return p.object(start)
	}
	if parameters, explicit := p.braceParameters(); explicit {
		return p.braceLambda(start, parameters, false)
	}

	current := p.peek()
	next := p.tokens[min(p.index+1, len(p.tokens)-1)]
	if current.Kind == lexer.Identifier && next.Kind == lexer.Symbol && next.Value.String() == "(" {
		after := p.afterParentheses(p.index + 1)
		if after >= 0 {
			token := p.tokens[after]
			if token.Kind == lexer.Symbol && (token.Value.String() == "{" || token.Value.String() == ":") {
				return p.object(start)
			}
		}
	}
	if current.Kind == lexer.String || current.Kind == lexer.Number || p.is("[") ||
		current.Kind == lexer.Identifier && next.Kind == lexer.Symbol &&
			(next.Value.String() == ":" || next.Value.String() == "," || next.Value.String() == "}") {
		return p.object(start)
	}
	return p.implicitBraceLambda(start)
}

func (p *parser) braceParameters() (parameters []*Parameter, explicit bool) {
	probe := *p
	defer func() {
		if failure := recover(); failure != nil {
			if _, parseError := failure.(*Error); !parseError {
				panic(failure)
			}
			parameters, explicit = nil, false
		}
	}()
	parameters = make([]*Parameter, 0)
	for !probe.take("->") {
		if probe.peek().Kind != lexer.Identifier {
			return nil, false
		}
		start := probe.position()
		name := probe.identifier()
		annotation := probe.annotation()
		parameters = append(parameters, &Parameter{
			Base: probe.location(FunctionParameter, start), Name: name, TypeAnnotation: annotation,
		})
		if !probe.take(",") && !probe.is("->") {
			return nil, false
		}
	}
	p.index, p.tokens = probe.index, probe.tokens
	return parameters, true
}

func (p *parser) braceLambda(start lexer.Position, parameters []*Parameter, implicit bool) *Arrow {
	body := p.blockContents(start)
	if len(body.Body) == 1 {
		if expr, ok := body.Body[0].(*Expression); ok && expr.Kind == ExpressionStatement {
			return &Arrow{Base: p.location(ArrowFunctionExpression, start), Parameters: parameters, Body: expr.Expression, ImplicitParameter: implicit}
		}
	}
	if len(body.Body) > 0 {
		last := len(body.Body) - 1
		if expr, ok := body.Body[last].(*Expression); ok && expr.Kind == ExpressionStatement {
			expr.Kind = ReturnStatement
		}
	}
	return &Arrow{Base: p.location(ArrowFunctionExpression, start), Parameters: parameters, Body: body, ImplicitParameter: implicit}
}

func (p *parser) startsTrailingLambda() bool {
	return p.is("{") || !p.typeScript && (p.is("async") || p.is("sync")) && p.tokenAfterIs("{")
}

func (p *parser) trailingLambda() *Arrow {
	start := p.position()
	async := p.take("async")
	sync := !async && p.take("sync")
	braceStart := p.position()
	p.expect("{")
	var lambda *Arrow
	if parameters, explicit := p.braceParameters(); explicit {
		lambda = p.braceLambda(braceStart, parameters, false)
	} else {
		lambda = p.implicitBraceLambda(braceStart)
	}
	lambda.Async, lambda.Sync = async, sync
	lambda.Base.Range.Start = start
	return lambda
}

func (p *parser) implicitBraceLambda(start lexer.Position) *Arrow {
	it := &Identifier{Base{Kind: IdentifierKind, Range: lexer.Range{Start: start, End: start}}, "it"}
	parameter := &Parameter{Base: p.location(FunctionParameter, start), Name: it}
	return p.braceLambda(start, []*Parameter{parameter}, true)
}
