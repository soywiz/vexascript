package analysis

import (
	"fmt"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type orderingCategory uint8

const (
	noOrderingCategory orderingCategory = iota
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
	if r.isUncheckableComparisonOperand(binary.Left, left, leftScope) || r.isUncheckableComparisonOperand(binary.Right, right, rightScope) {
		return
	}
	if category := r.orderingCategory(left); category != unordered && category == r.orderingCategory(right) {
		return
	}
	left = r.orderingOperandLabel(binary.Left, left)
	right = r.orderingOperandLabel(binary.Right, right)
	r.reportMissingOperatorOverload(binary, left, right)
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

// Only a bare type parameter or an unchecked expression postpones comparison.
// A declared unknown is a real type, distinct from a missing expression type.
func (r *Result) isUncheckableComparisonOperand(node syntax.Node, name string, scope *scope) bool {
	if name == "any" || name == "" || name == "unknown" && r.typeMembers[node].scope == nil {
		return true
	}
	if id, ok := node.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.unresolvedType {
			return true
		}
	}
	parameter, _ := scope.lexicalTypeParameter(name)
	return parameter != nil
}

func (r *Result) orderingCategory(name string) orderingCategory {
	if members := splitTypeList(name, '|'); len(members) > 1 {
		category := noOrderingCategory
		for _, member := range members {
			if member == "never" {
				continue
			}
			current := r.orderingCategory(member)
			if current == unordered || category != noOrderingCategory && current != category {
				return unordered
			}
			category = current
		}
		if category == noOrderingCategory {
			return unordered
		}
		return category
	}
	switch name {
	case "numeric":
		return numericOrdering
	case "Date":
		return dateOrdering
	}
	switch primitiveType(name) {
	case "int", "number", "long", "bigint":
		return numericOrdering
	case "string":
		return stringOrdering
	}
	if enumeration := r.Enums[name]; enumeration != nil && r.isIntEnumLikeType(enumeration) {
		return numericOrdering
	}
	return unordered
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
			Code: CodeSemanticError, Message: fmt.Sprintf("Operator '%s' must declare %s", operator, requirement),
			Range: name.Range, FullRange: true,
		})
	}
}
