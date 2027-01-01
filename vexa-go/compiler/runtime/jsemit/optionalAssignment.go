package jsemit

import (
	"fmt"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// A lexical block can reuse generated names outside its scope.
func (e emitter) withGeneratedSymbolScope() emitter {
	counter := *e.generated
	e.generated = &counter
	return e
}

func (e emitter) withOptionalAssignmentScope() emitter {
	e.optionalAssignmentTemps = new([]string)
	return e
}

func (e emitter) optionalAssignmentDeclaration() string {
	if e.optionalAssignmentTemps == nil || len(*e.optionalAssignmentTemps) == 0 {
		return ""
	}
	return "let " + strings.Join(*e.optionalAssignmentTemps, ", ") + ";"
}

func (e emitter) scopedBlock(block *syntax.Block) string {
	if block == nil {
		return "{}"
	}
	scope := e.withOptionalAssignmentScope()
	body := scope.block(block.Body)
	if declaration := scope.optionalAssignmentDeclaration(); declaration != "" {
		return "{\n" + declaration + body[1:]
	}
	return body
}

func (e emitter) nextGeneratedSymbol(prefix string) string {
	name := fmt.Sprintf("%s_%d", prefix, *e.generated)
	*e.generated++
	return name
}

func (e emitter) nextOptionalAssignmentTemp() string {
	for {
		name := e.nextGeneratedSymbol("$$temp")
		if e.optionalAssignmentTemps == nil {
			return name
		}
		if !slices.Contains(*e.optionalAssignmentTemps, name) {
			*e.optionalAssignmentTemps = append(*e.optionalAssignmentTemps, name)
			return name
		}
	}
}

func (e emitter) optionalAssignment(member *syntax.Member, value syntax.Node, operator string) string {
	name := e.nextOptionalAssignmentTemp()
	precedence := syntax.Precedence("=")
	receiver := e.expression(member.Object, precedence)
	property := e.expression(member.Property, 0)
	target := name + "." + property
	if member.Computed {
		target = name + "[" + property + "]"
	}
	right := e.expression(value, precedence)
	assignment := name + " != null ? " + target + " " + operator + " " + right + " : undefined"
	if e.optionalAssignmentTemps != nil {
		return "(" + name + " = " + receiver + ", " + assignment + ")"
	}
	return "(() => { const " + name + " = " + receiver + "; return " + assignment + "; })()"
}

// Extension properties are functions at runtime. Preserve evaluation order and
// the result of the write even if the setter returns nothing.
func (e emitter) extensionPropertyWrite(write, target syntax.Node) string {
	var property analysis.Extension
	var object string
	switch node := target.(type) {
	case *syntax.Identifier:
		implicit, lambda, ok := e.analysis.ImplicitProperty(node)
		if !ok || implicit.Setter == "" {
			return ""
		}
		property, object = implicit, e.implicitReceiver(lambda)
	case *syntax.Member:
		member, ok := e.analysis.MemberExtension(node)
		if !ok || member.Setter == "" {
			return ""
		}
		property, object = member, e.expression(node.Object, 15)
	default:
		return ""
	}
	optional := syntax.IsOptionalChain(target)
	if assignment, ok := write.(*syntax.Binary); ok && assignment.Operator == "=" && !optional && write == e.discarded {
		return property.Setter + "(" + object + ", " + e.expression(assignment.Right, syntax.Precedence("=")) + ")"
	}

	return e.withAssignmentTemps(func(scope emitter) string {
		receiver := scope.nextOptionalAssignmentTemp()
		body := scope.setterWrite(write, property.RuntimeName+"("+receiver+")", func(value string) string {
			return property.Setter + "(" + receiver + ", " + value + ")"
		})
		if optional {
			body = receiver + " == null ? undefined : " + body
		}
		return "(" + receiver + " = " + object + ", " + body + ")"
	})
}

// The setter's return value is independent of the assignment or update result.
func (e emitter) setterWrite(write syntax.Node, getter string, setter func(string) string) string {
	value := e.nextOptionalAssignmentTemp()
	read := value + " = " + getter + ", "
	store := func(expression string) string {
		return "(" + setter(expression) + ", " + value + ")"
	}
	var body string
	switch node := write.(type) {
	case *syntax.Update:
		result, update := value, node.Operator+value
		if !node.Prefix {
			result = e.nextOptionalAssignmentTemp()
			update = result + " = " + value + node.Operator
		}
		body = "(" + read + update + ", " + setter(value) + ", " + result + ")"
	case *syntax.Binary:
		right := e.expression(node.Right, syntax.Precedence("="))
		switch node.Operator {
		case "=":
			body = store(value + " = " + right)
		case "&&=", "||=", "??=":
			body = "(" + read + value + " " + strings.TrimSuffix(node.Operator, "=") + " " + store(value+" = "+right) + ")"
		default:
			updated := value + " " + node.Operator + " " + right
			if operator, ok := e.operators[node]; ok {
				updated = value + " = " + operatorCallText(operator, value, right)
			}
			body = "(" + read + store(updated) + ")"
		}
	}
	return body
}

func (e emitter) withAssignmentTemps(emit func(emitter) string) string {
	if e.optionalAssignmentTemps != nil {
		return emit(e)
	}
	scope := e.withOptionalAssignmentScope()
	result := emit(scope)
	return "(() => { " + scope.optionalAssignmentDeclaration() + " return " + result + "; })()"
}
