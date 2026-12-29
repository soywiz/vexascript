package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

func (p *parser) braceExpression(start lexer.Position) Node {
	if parameters, explicit := p.braceParameters(); explicit {
		return p.braceLambda(start, parameters, false)
	}
	if p.startsBraceObject() {
		if object := p.tryBraceObject(start); object != nil {
			if !p.typeScript && !object.TrailingComma && len(object.Properties) == 1 {
				if entry, ok := object.Properties[0].(*ObjectEntry); ok && entry.Shorthand {
					return &Arrow{
						Base: p.location(ArrowFunctionExpression, start), Parameters: []*Parameter{},
						Body: entry.Value, ContextualObjectLiteral: object,
					}
				}
			}
			return object
		}
	}
	return p.implicitBraceLambda(start)
}

func (p *parser) startsBraceObject() bool {
	if p.is("}") || p.is("...") || p.is("[") || p.objectMethodModifier() != "" {
		return true
	}
	kind := p.tokens.KindAt(p.index)
	if kind != lexer.Identifier && kind != lexer.String && kind != lexer.Number {
		return false
	}
	next := p.tokens.At(min(p.index+1, p.tokens.Len()-1))
	if next.Kind == lexer.Symbol {
		switch next.Value.String() {
		case ":", ",", "(", "<", "}":
			return true
		}
	}
	return false
}

func (p *parser) tryBraceObject(start lexer.Position) (object *Object) {
	probe := *p
	defer func() {
		if failure := recover(); failure != nil {
			if _, parseError := failure.(*Error); !parseError {
				panic(failure)
			}
			object = nil
		}
	}()
	object = probe.object(start)
	p.index, p.typeClosePrefix = probe.index, probe.typeClosePrefix
	return object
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
		if probe.peek().Kind != lexer.Identifier && !probe.is("{") && !probe.is("[") {
			return nil, false
		}
		start := probe.position()
		name := probe.binding()
		optional := probe.take("?")
		annotation := probe.annotation()
		parameters = append(parameters, &Parameter{
			Base: probe.location(FunctionParameter, start), Name: name, TypeAnnotation: annotation, Optional: optional,
		})
		if !probe.take(",") && !probe.is("->") {
			return nil, false
		}
	}
	p.index, p.typeClosePrefix = probe.index, probe.typeClosePrefix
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
