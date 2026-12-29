package analysis

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) recordIntegerDivisionWarning(node *syntax.Binary, result string) {
	if result != "int" {
		return
	}
	left, right := integerDivisionLiterals(node)
	if left == nil {
		return
	}
	value, numerator := left.Value.(float64)
	divisor, denominator := right.Value.(float64)
	if !numerator || !denominator || divisor == 0 || math.Trunc(value/divisor) != 0 {
		return
	}
	hint := "use / if a fractional result is intended"
	if node.Operator == "/" {
		hint = "convert either operand to number if a fractional result is intended"
	}
	if r.integerDivisionWarnings == nil {
		r.integerDivisionWarnings = make(map[*syntax.Binary]Issue)
	}
	r.integerDivisionWarnings[node] = Issue{
		Message: fmt.Sprintf("Integer literal division %s %s %s truncates to 0; %s",
			integerDivisionLiteral(left), node.Operator, integerDivisionLiteral(right), hint),
		Range: node.Location(), Warning: true,
	}
}

func integerDivisionLiterals(node *syntax.Binary) (left, right *syntax.Literal) {
	if node.Operator != "\\" && node.Operator != "/" {
		return nil, nil
	}
	left, leftLiteral := node.Left.(*syntax.Literal)
	right, rightLiteral := node.Right.(*syntax.Literal)
	if !leftLiteral || !rightLiteral || left.Kind != syntax.IntLiteral || right.Kind != syntax.IntLiteral {
		return nil, nil
	}
	if node.Operator == "/" && (!left.ExplicitInt || !right.ExplicitInt) {
		return nil, nil
	}
	return left, right
}

func integerDivisionLiteral(node *syntax.Literal) string {
	value, _ := json.Marshal(node.Value)
	if node.ExplicitInt {
		return string(value) + "i"
	}
	return string(value)
}

// LoweringWarnings returns emission diagnostics in source order.
func (r *Result) LoweringWarnings() []Issue {
	warnings := slices.Collect(maps.Values(r.integerDivisionWarnings))
	slices.SortFunc(warnings, func(left, right Issue) int {
		return cmp.Compare(left.Range.Start.Offset, right.Range.Start.Offset)
	})
	return warnings
}
