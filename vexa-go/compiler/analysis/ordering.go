package analysis

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type orderingCategory uint8

const (
	uncheckedOrdering orderingCategory = iota
	unordered
	numericOrdering
	stringOrdering
	dateOrdering
)

func (r *Result) checkOrderingComparison(binary *syntax.Binary, left, right string, scope *scope) {
	if r.skipTypeChecks || !isOrderingComparisonOperator(binary.Operator) {
		return
	}
	leftScope, rightScope := r.expressionScope(binary.Left, scope), r.expressionScope(binary.Right, scope)
	left, right = leftScope.resolveType(left), rightScope.resolveType(right)
	a, b := r.orderingCategory(left, leftScope), r.orderingCategory(right, rightScope)
	if a == uncheckedOrdering || b == uncheckedOrdering || a != unordered && a == b {
		return
	}
	r.addIssue(r.binaryOperatorNode(binary), "MYL2017", "Operator '%s' is not defined for types '%s' and '%s'",
		binary.Operator, optionalTypeLabel(left), optionalTypeLabel(right))
}

func isOrderingComparisonOperator(operator string) bool {
	return operator == "<" || operator == ">" || operator == "<=" || operator == ">=" || operator == "<=>"
}

func (r *Result) binaryOperatorNode(binary *syntax.Binary) syntax.Node {
	span := lexer.Range{Start: binary.Left.Location().End, End: binary.Right.Location().Start}
	for span.Start.Offset < span.End.Offset {
		token, _, found := r.program.BoundaryTokens(span)
		if !found || token.Range.Start.Offset >= span.End.Offset {
			break
		}
		if token.Value.String() == binary.Operator {
			return syntax.Base{Range: token.Range}
		}
		span.Start = token.Range.End
	}
	return binary
}

func (r *Result) orderingCategory(name string, scope *scope) orderingCategory {
	if members := splitTypeList(name, '|'); len(members) > 1 {
		category := uncheckedOrdering
		for _, member := range members {
			if member == "never" {
				continue
			}
			current := r.orderingCategory(member, scope)
			if current == uncheckedOrdering {
				return uncheckedOrdering
			}
			if category != uncheckedOrdering && current != category {
				return unordered
			}
			category = current
		}
		return category
	}
	switch name {
	case "numeric":
		return numericOrdering
	case "Date":
		return dateOrdering
	case "any", "unknown", "":
		return uncheckedOrdering
	case "object", "symbol":
		return unordered
	}
	switch primitiveType(name) {
	case "int", "number", "long", "bigint":
		return numericOrdering
	case "string":
		return stringOrdering
	case "boolean", "void", "null", "undefined", "never":
		return unordered
	}
	if enumeration := r.Enums[name]; enumeration != nil {
		for index, member := range enumeration.Members {
			if !isNumberType(r.Types[member.Initializer]) && !r.enumConstant(enumeration, index).constant {
				return unordered
			}
		}
		return numericOrdering
	}
	base, _ := typeReference(name)
	if r.classes[base].Declaration != nil || r.Interfaces[base] != nil ||
		strings.HasPrefix(name, "{") || strings.HasPrefix(name, "enum:") || strings.HasSuffix(name, "[]") {
		return unordered
	}
	if class, _ := scope.classType(base); class != nil {
		return unordered
	}
	return uncheckedOrdering
}

func (r *Result) checkOperatorArity(name *syntax.Identifier, operator string, arity int) {
	var requirement string
	switch operator {
	case "[]":
		if arity < 1 {
			requirement = "at least one parameter"
		}
	case "[]=":
		if arity < 2 {
			requirement = "at least two parameters"
		}
	case "+", "-":
		if arity > 1 {
			requirement = "at most one parameter"
		}
	default:
		if arity != 1 {
			requirement = "exactly one parameter"
		}
	}
	if requirement != "" {
		r.Issues = append(r.Issues, Issue{
			Code: "MYL2000", Message: fmt.Sprintf("Operator '%s' must declare %s", operator, requirement),
			Range: name.Range, FullRange: true,
		})
	}
}
