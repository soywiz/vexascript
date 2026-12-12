package jsemit

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) match(node *syntax.Match) string {
	name := ""
	var body []string
	if node.Subject != nil {
		name = fmt.Sprintf("$$match_%d", *e.generated)
		*e.generated++
		body = append(body, "const "+name+" = "+e.expression(node.Subject, 0)+";")
	}
	for _, arm := range node.Arms {
		result := "return " + e.expression(arm.Body, 0) + ";"
		switch {
		case arm.Pattern != nil:
			condition, bindings := e.pattern(arm.Pattern, name)
			body = append(body, "if ("+condition+") { "+strings.Join(append(bindings, result), " ")+" }")
		case arm.Condition != nil:
			body = append(body, "if ("+e.expression(arm.Condition, 0)+") { "+result+" }")
		default:
			body = append(body, result)
		}
	}
	return "(() => { " + strings.Join(body, " ") + " })()"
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
