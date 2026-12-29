package syntax

import "github.com/soywiz/vexascript/vexa-go/compiler/lexer"

type Label struct {
	Base
	Label *Identifier `json:"label"`
	Body  Node        `json:"body"`
}

type With struct {
	Base
	Body   Node `json:"body"`
	Object Node `json:"object"`
}

type BranchStatement struct {
	Base
	Label *Identifier `json:"label,omitempty"`
}

func (p *parser) branchStatement(kind Kind, start lexer.Position) *BranchStatement {
	node := p.branchExpression(kind, start)
	p.endStatement()
	return node
}

func (p *parser) branchExpression(kind Kind, start lexer.Position) *BranchStatement {
	var label *Identifier
	if p.peek().Kind == lexer.Identifier && p.position().Line == start.Line && !p.is("else") {
		label = p.identifier()
	}
	return &BranchStatement{p.location(kind, start), label}
}

func (p *parser) returnExpression(start lexer.Position) *Expression {
	var result Node
	if p.position().Line == start.Line && p.peek().Kind != lexer.EndOfFile {
		switch {
		case p.is("}") || p.is(")") || p.is("]") || p.is(";") || p.is(",") || p.is(":") || p.is("else"):
		default:
			result = p.expression(1)
		}
	}
	return &Expression{p.location(ReturnStatement, start), result}
}

type Switch struct {
	Base
	Discriminant Node          `json:"discriminant"`
	Cases        []*SwitchCase `json:"cases"`
}

type SwitchCase struct {
	Base
	Consequent []Node         `json:"consequent"`
	Test       Node           `json:"test,omitempty"`
	HeaderEnd  lexer.Position `json:"-"`
}

func (p *parser) switchStatement(start lexer.Position) *Switch {
	p.expect("(")
	value := p.expression(1)
	p.expect(")")
	p.expect("{")
	cases := make([]*SwitchCase, 0)
	for !p.take("}") {
		if p.take(";") {
			continue
		}
		caseStart := p.position()
		var test Node
		if p.take("case") {
			test = p.expression(1)
		} else {
			p.expect("default")
		}
		p.expect(":")
		headerEnd := p.previousEnd()
		body := make([]Node, 0)
		for !p.is("case") && !p.is("default") && !p.is("}") && p.peek().Kind != lexer.EndOfFile {
			if !p.take(";") {
				body = append(body, p.statement())
			}
		}
		cases = append(cases, &SwitchCase{p.location(SwitchCaseKind, caseStart), body, test, headerEnd})
	}
	return &Switch{p.location(SwitchStatement, start), value, cases}
}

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
	Body           *Block      `json:"body"`
	Parameter      Node        `json:"parameter,omitempty"`
	TypeAnnotation *Identifier `json:"typeAnnotation,omitempty"`
}

// Keep the in separator out of binary expressions after a member or index.
func (p *parser) startsForTarget() bool {
	i := p.index
	if p.peek().Kind == lexer.Identifier {
		i++
	} else if !p.is("{") && !p.is("[") && !p.is("(") {
		return false
	}
	for i >= 0 && i < p.tokens.Len()-1 {
		token := p.tokens.At(i)
		if token.Kind == lexer.Identifier {
			return token.Value.String() == "in" || token.Value.String() == "of"
		}
		if token.Kind != lexer.Symbol {
			return false
		}
		switch token.Value.String() {
		case ".":
			if p.tokens.KindAt(i+1) != lexer.Identifier {
				return false
			}
			i += 2
		case "[":
			i = p.afterGroup(i, "[", "]")
		case "(":
			i = p.afterParentheses(i)
		case "{":
			i = p.afterGroup(i, "{", "}")
		default:
			return false
		}
	}
	return false
}

func (p *parser) forStatement(start lexer.Position) Node {
	isAwait := p.take("await")
	p.expect("(")
	var initializer Node
	initializerStart := p.position()
	switch {
	case p.startsVariable():
		initializer = p.variable(initializerStart, false)
	case p.startsForTarget():
		if p.is("{") || p.is("[") {
			initializer = p.assignmentPattern()
		} else {
			initializer = p.postfix(p.primary(), initializerStart)
		}
	case !p.is(";"):
		initializer = p.sequenceExpression()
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
		condition = p.sequenceExpression()
	}
	p.expect(";")
	if !p.is(")") {
		update = p.sequenceExpression()
	}
	p.expect(")")
	body := p.statement()
	return &ForLoop{p.location(ForStatement, start), body, initializer, condition, update}
}

func (p *parser) tryStatement(start lexer.Position) Node {
	node := &Try{TryBlock: p.block()}
	catchStart := p.position()
	if p.take("catch") {
		var parameter Node
		var annotation *Identifier
		if p.take("(") {
			parameter = p.binding()
			annotation = p.annotation()
			p.expect(")")
		}
		body := p.block()
		node.CatchClause = &CatchClause{p.location(CatchClauseKind, catchStart), body, parameter, annotation}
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
