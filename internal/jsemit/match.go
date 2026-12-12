package jsemit

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) match(node *syntax.Match) string {
	parameter, argument := "", ""
	if node.Subject != nil {
		parameter, argument = "__vexa_match_subject", e.expression(node.Subject, 0)
	}
	body := e.matchChain(node, parameter, func(branch syntax.Node) string {
		return controlBody(e.matchValueBranch(branch, returning))
	})
	return "((" + parameter + ") => " + controlBlock([]string{body}) + ")(" + argument + ")"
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
		return e.controlBranch(body, continuation)
	}
	return e.controlValue(body, continuation)
}

func (e emitter) matchChain(node *syntax.Match, subject string, emitBranch func(syntax.Node) string) string {
	var branches []string
	for _, arm := range node.Arms {
		body := emitBranch(arm.Body)
		condition := ""
		if arm.Pattern != nil {
			var bindings []string
			condition, bindings = e.pattern(arm.Pattern, subject)
			if _, regex := arm.Pattern.Operand.(*syntax.RegExp); arm.Pattern.Kind == syntax.PatternLiteral && !regex {
				condition = "Object.is(" + subject + ", " + e.expression(arm.Pattern.Operand, 0) + ")"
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

func (e emitter) pattern(p *syntax.Pattern, value string) (string, []string) {
	switch p.Kind {
	case syntax.PatternLiteral:
		if _, ok := p.Operand.(*syntax.RegExp); ok {
			return "typeof " + value + " === \"string\" && (" + e.expression(p.Operand, 0) + ").test(" + value + ")", nil
		}
		return value + " === " + e.expression(p.Operand, 0), nil
	case syntax.PatternCompare:
		return value + " " + p.Operator + " " + e.expression(p.Operand, 9), nil
	case syntax.PatternType:
		return typeMatches(p.Type.Name, value), nil
	case syntax.PatternBinding:
		condition := "true"
		if p.Type != nil {
			condition = typeMatches(p.Type.Name, value)
		}
		return condition, []string{"const " + p.Name.Name + " = " + value + ";"}
	case syntax.PatternLogical:
		left, leftBindings := e.pattern(p.Elements[0], value)
		right, rightBindings := e.pattern(p.Elements[1], value)
		connector := " && "
		if p.Operator == "or" {
			connector = " || "
		}
		return "(" + left + connector + right + ")", append(leftBindings, rightBindings...)
	case syntax.PatternArray:
		return e.arrayPattern(p, value)
	case syntax.PatternObject:
		guards := []string{value + " != null", "typeof " + value + " === \"object\""}
		var bindings []string
		for _, property := range p.Properties {
			key := quoted(property.Key)
			guard, names := e.pattern(property.Pattern, value+"["+key+"]")
			guards = append(guards, key+" in "+value, "("+guard+")")
			bindings = append(bindings, names...)
		}
		return strings.Join(guards, " && "), bindings
	default:
		return "true", nil
	}
}

func (e emitter) arrayPattern(p *syntax.Pattern, value string) (string, []string) {
	rest := -1
	for i, item := range p.Elements {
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
	var bindings []string
	for i, item := range p.Elements {
		if i == rest {
			continue
		}
		index := strconv.Itoa(i)
		if rest >= 0 && i > rest {
			index = value + ".length - " + strconv.Itoa(len(p.Elements)-i)
		}
		guard, names := e.pattern(item, value+"["+index+"]")
		guards = append(guards, "("+guard+")")
		bindings = append(bindings, names...)
	}
	return strings.Join(guards, " && "), bindings
}

func typeMatches(name, value string) string {
	switch name {
	case "string", "number", "boolean", "bigint", "undefined", "function", "symbol":
		return "typeof " + value + " === " + quoted(name)
	case "object":
		return value + " != null && typeof " + value + " === \"object\""
	case "long":
		return "typeof " + value + " === \"bigint\""
	case "int":
		return "Number.isInteger(" + value + ") && " + value + " >= -2147483648 && " + value + " <= 2147483647"
	case "numeric":
		return "(typeof " + value + " === \"number\" || typeof " + value + " === \"bigint\")"
	case "void":
		return value + " === undefined"
	case "null":
		return value + " === null"
	case "unknown", "any":
		return "true"
	default:
		return value + " instanceof " + name
	}
}
