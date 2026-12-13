package jsemit

import (
	"fmt"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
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

func (e emitter) nextOptionalAssignmentTemp() string {
	for {
		name := fmt.Sprintf("$$temp_%d", *e.generated)
		*e.generated++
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
