package syntax

import "github.com/soywiz/vexascript/internal/lexer"

type ForLoop struct {
	Base
	Body        Node `json:"body"`
	Initializer Node `json:"initializer,omitempty"`
	Condition   Node `json:"condition,omitempty"`
	Update      Node `json:"update,omitempty"`
}

type Try struct {
	Base
	TryBlock     *Block       `json:"tryBlock"`
	CatchClause  *CatchClause `json:"catchClause,omitempty"`
	FinallyBlock *Block       `json:"finallyBlock,omitempty"`
}

type CatchClause struct {
	Base
	Body      *Block      `json:"body"`
	Parameter *Identifier `json:"parameter,omitempty"`
}

func (p *parser) forStatement(start lexer.Position) Node {
	isAwait := p.take("await")
	p.expect("(")
	var initializer Node
	initializerStart := p.position()
	switch {
	case p.is("var") || p.is("let") || p.is("const") || !p.typeScript && p.is("val"):
		initializer = p.variable(initializerStart)
	case p.peek().Kind == lexer.Identifier && (p.tokenAfterIs("of") || p.tokenAfterIs("in")):
		initializer = p.identifier()
	case !p.is(";"):
		initializer = p.expression(1)
	}
	if p.is("in") || p.is("of") {
		kind := p.advance().Value.String()
		iterable := p.expression(1)
		p.expect(")")
		body := p.statement()
		return &ForEach{p.location(ForStatement, start), body, isAwait, kind, initializer, iterable, p.typeScript}
	}
	p.expect(";")
	var condition, update Node
	if !p.is(";") {
		condition = p.expression(1)
	}
	p.expect(";")
	if !p.is(")") {
		update = p.expression(1)
	}
	p.expect(")")
	body := p.statement()
	return &ForLoop{p.location(ForStatement, start), body, initializer, condition, update}
}

func (p *parser) tryStatement(start lexer.Position) Node {
	node := &Try{TryBlock: p.block()}
	catchStart := p.position()
	if p.take("catch") {
		var parameter *Identifier
		if p.take("(") {
			parameter = p.identifier()
			p.expect(")")
		}
		body := p.block()
		node.CatchClause = &CatchClause{p.location(CatchClauseKind, catchStart), body, parameter}
	}
	if p.take("finally") {
		node.FinallyBlock = p.block()
	}
	if node.CatchClause == nil && node.FinallyBlock == nil {
		p.fail("Expected 'catch' or 'finally' after try block")
	}
	node.Base = p.location(TryStatement, start)
	return node
}

func (p *parser) keywordExpression(start lexer.Position, kind Kind, keyword string) Node {
	if p.position().Line > start.Line || p.peek().Kind == lexer.EndOfFile || p.is("}") || p.is(";") {
		p.fail("Expected expression after '" + keyword + "'")
	}
	expression := p.expression(1)
	node := &Expression{p.location(kind, start), expression}
	p.endStatement()
	return node
}
