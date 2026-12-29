package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func numeric(t string) bool { return t == "int" || t == "number" }

func assignable(from, to string) bool {
	if required, optional := strings.CutSuffix(to, "?"); optional && from != to {
		return from == "undefined" || assignable(from, required)
	}
	if fromElement, fromReadOnly, fromArray := arrayType(from); fromArray {
		if toElement, toReadOnly, toArray := arrayType(to); toArray {
			return (!fromReadOnly || toReadOnly) && assignable(fromElement, toElement)
		}
	}
	return from == "any" || to == "any" || to == "unknown" || from == to ||
		from == "int" && to == "number" || from == "long" && to == "bigint" || from == "object" && strings.HasPrefix(to, "{") ||
		to == "object" && strings.HasPrefix(from, "{") || to == "boolean" && (from == "true" || from == "false")
}

func literalType(node *syntax.Literal) string {
	switch node.Kind {
	case syntax.IntLiteral:
		if node.ExplicitInt {
			return "int"
		}
		return "number"
	case syntax.FloatLiteral:
		return "number"
	case syntax.StringLiteral:
		return "string"
	case syntax.BooleanLiteral:
		return "boolean"
	case syntax.CharacterLiteral:
		return "int"
	case syntax.BigIntLiteral:
		return "bigint"
	case syntax.LongLiteral:
		return "long"
	default:
		return "any"
	}
}

func binaryType(node *syntax.Binary, left, right string) string {
	switch node.Operator {
	case "<", ">", "<=", ">=", "==", "!=", "===", "!==", "in", "is", "instanceof":
		return "boolean"
	case "<=>", "<<", ">>", ">>>", "&", "|", "^", "\\":
		return "int"
	case "+":
		if left == "string" || right == "string" {
			return "string"
		}
	case "??":
		switch left {
		case "unknown", "null", "undefined", "void":
			return right
		}
		if !nullishUnion(left) {
			return left
		}
		retained := assertedNonNullType(left)
		if retained == "never" {
			return right
		}
		if right == "never" || assignable(right, retained) {
			return retained
		}
		if assignable(retained, right) {
			return right
		}
		return optionalTypeLabel(joinedTypeUnion([]string{retained, right}))
	case "||", "&&":
		if right == "never" {
			if node.Operator != "&&" {
				var retained []string
				for _, member := range splitTypeList(strings.TrimSuffix(left, "?"), '|') {
					if member != "null" && member != "undefined" {
						retained = append(retained, member)
					}
				}
				if len(retained) == 0 {
					return "never"
				}
				return strings.Join(retained, " | ")
			}
			return left
		}
	}
	if left == right {
		return left
	}
	if numeric(left) && numeric(right) {
		return "number"
	}
	return "any"
}
