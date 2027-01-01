package jsemit

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) match(node *syntax.Match) string {
	parameter, argument := "", ""
	if node.Subject != nil {
		parameter, argument = syntax.UnusedIdentifierName(node, "__vexa_match_subject"), e.expression(node.Subject, syntax.Precedence("="))
	}
	body := e.matchChain(node, parameter, func(branch syntax.Node) string {
		return statementsAsBody(e.matchValueBranch(branch, returning))
	})
	return "((" + parameter + ") => " + controlBlock([]string{body}) + ")(" + argument + ")"
}

func (e emitter) matchNeedsOuterScope(match *syntax.Match) bool {
	for _, arm := range match.Arms {
		if syntax.SomeInFunction(arm.Body, func(part syntax.Node) bool {
			switch n := part.(type) {
			case *syntax.BranchStatement:
				return true
			case *syntax.Expression:
				return n.Kind == syntax.ReturnStatement
			case *syntax.Unary:
				return n.Operator == "yield" || n.Operator == "yield*" || e.isAwait(n)
			}
			return e.isAwait(part)
		}) {
			return true
		}
	}
	return false
}

func matchSubjectInline(match *syntax.Match) bool {
	_, identifier := match.Subject.(*syntax.Identifier)
	return match.Subject == nil || identifier
}

func (e emitter) inlineMatchSubject(match *syntax.Match) string {
	if match.Subject == nil {
		return ""
	}
	return e.expression(match.Subject, 0)
}

func (e emitter) matchStatement(body syntax.Node) string {
	switch body.(type) {
	case *syntax.Block, *syntax.If, *syntax.Expression, *syntax.BranchStatement:
		return e.statement(body)
	default:
		return e.expression(body, 0) + ";"
	}
}

func (e emitter) matchValueBranch(body syntax.Node, continuation continueExpression) []string {
	if _, block := body.(*syntax.Block); block {
		return e.lowerValueBranch(body, continuation)
	}
	slot := e.reserveStatement(body)
	value := e.lowerControlExpression(body, continuation)
	if e.blockStatements != nil {
		e.recordStatement(slot, strings.Join(value, "\n"))
	}
	return value
}

func (e emitter) matchChain(node *syntax.Match, subject string, emitBranch func(syntax.Node) string) string {
	var branches []string
	for _, arm := range node.Arms {
		body := emitBranch(arm.Body)
		condition := ""
		if arm.Pattern != nil {
			condition = e.capturedPatternTest(arm.Pattern, subject)
			target := &syntax.Identifier{Base: syntax.Base{Kind: syntax.IdentifierKind}, Name: subject}
			var bindings []string
			for _, declaration := range arm.Pattern.BindingDeclarations(target) {
				bindings = append(bindings, e.statement(declaration))
			}
			if len(bindings) > 0 {
				if contents, block := strings.CutPrefix(body, "{\n"); block {
					body = strings.TrimSuffix(contents, "\n}")
				}
				body = controlBlock(append(bindings, body))
			}
		} else if arm.Condition != nil {
			condition = e.expression(arm.Condition, 0)
		}
		if condition != "" {
			body = "if (" + condition + ") " + body
		}
		branches = append(branches, body)
	}
	return strings.Join(branches, " else ")
}

var matcherIdentifier = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

func (e emitter) capturedPatternTest(pattern *syntax.Pattern, value string) string {
	if matcherIdentifier.MatchString(value) {
		return e.patternTest(pattern, value)
	}
	return "(($_pattern) => " + e.patternTest(pattern, "$_pattern") + ")(" + value + ")"
}

func (e emitter) patternTest(p *syntax.Pattern, value string) string {
	switch p.Kind {
	case syntax.PatternLiteral:
		if _, ok := p.Operand.(*syntax.RegExp); ok {
			return "typeof " + value + " === \"string\" && " + e.expression(p.Operand, 0) + ".test(" + value + ")"
		}
		return "Object.is(" + value + ", " + e.expression(p.Operand, 0) + ")"
	case syntax.PatternCompare:
		return value + " " + p.Operator + " " + e.expression(p.Operand, 0)
	case syntax.PatternType:
		return e.typeMatches(p.Type, value)
	case syntax.PatternExpression:
		return value + " instanceof " + e.expression(p.Operand, 0)
	case syntax.PatternBinding:
		if p.Type != nil {
			return e.typeMatches(p.Type, value)
		}
		return "true"
	case syntax.PatternLogical:
		left, right := e.patternTest(p.Elements[0], value), e.patternTest(p.Elements[1], value)
		connector := " && "
		if p.Operator == "or" {
			connector = " || "
		}
		return "(" + left + ")" + connector + "(" + right + ")"
	case syntax.PatternArray:
		return e.arrayPattern(p, value)
	case syntax.PatternObject:
		guards := []string{value + " !== null", value + " !== undefined",
			"(typeof " + value + " === \"object\" || typeof " + value + " === \"function\")"}
		for _, property := range p.Properties {
			if property.Computed || property.Spread != nil {
				return "false"
			}
			key := quoted(property.Key)
			guards = append(guards, key+" in "+value)
			if property.Pattern.Kind != syntax.PatternWildcard {
				guards = append(guards, e.capturedPatternTest(property.Pattern, value+"["+key+"]"))
			}
		}
		return strings.Join(guards, " && ")
	default:
		return "false"
	}
}

func (e emitter) arrayPattern(p *syntax.Pattern, value string) string {
	rest := -1
	for i, item := range p.Elements {
		if item.Kind == syntax.PatternSpread {
			return "false"
		}
		if item.Kind == syntax.PatternRest {
			rest = i
			break
		}
	}
	arity, comparison := len(p.Elements), " === "
	if rest >= 0 {
		arity--
		comparison = " >= "
	}
	guards := []string{"Array.isArray(" + value + ")", value + ".length" + comparison + strconv.Itoa(arity)}
	for i, item := range p.Elements {
		if i == rest || item.Kind == syntax.PatternHole {
			continue
		}
		index := strconv.Itoa(i)
		if rest >= 0 && i > rest {
			index = value + ".length - " + strconv.Itoa(len(p.Elements)-i)
		}
		guards = append(guards, e.capturedPatternTest(item, value+"["+index+"]"))
	}
	return strings.Join(guards, " && ")
}

func (e emitter) typeMatches(name *syntax.Identifier, value string) string {
	if primitive := syntax.PrimitiveMatcher(name.Name); primitive != "" {
		return "typeof " + value + " === " + quoted(primitive)
	}
	return value + " instanceof " + e.bindingName(name)
}
