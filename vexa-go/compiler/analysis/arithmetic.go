package analysis

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

func (r *Result) checkArithmetic(binary *syntax.Binary, left, right string, origin *scope) bool {
	if r.skipTypeChecks || binary.Kind != syntax.BinaryExpression {
		return false
	}
	switch binary.Operator {
	case "+", "-", "*", "/", "\\", "%", "**", "<<", ">>", ">>>", "&", "|", "^":
	default:
		return false
	}
	if r.unknownArithmeticOperand(binary.Left, left) {
		left = "unknown"
	}
	if r.unknownArithmeticOperand(binary.Right, right) {
		right = "unknown"
	}
	if left == "any" || right == "any" {
		return false
	}
	a, b := primitiveType(left), primitiveType(right)
	if (left == "unknown" && b != "" && b != "unknown") || (right == "unknown" && a != "" && a != "unknown") {
		return false
	}
	if binary.Operator == "+" && (a == "string" || b == "string") {
		return false
	}
	if binary.Operator == "\\" {
		if isNumberType(a) && isNumberType(b) {
			return false
		}
	} else if isNumberType(a) || isNumberType(b) || a == b && (a == "bigint" || a == "long") {
		return false
	}
	if a == "" || b == "" {
		other := ""
		if a == "unknown" {
			other, _ = typeReference(right)
		} else if b == "unknown" {
			other, _ = typeReference(left)
		}
		if class, _ := origin.classType(other); class == nil {
			return false
		}
	}
	r.addIssue(r.binaryOperatorNode(binary), "MYL2017", "Operator '%s' is not defined for types '%s' and '%s'", binary.Operator, left, right)
	return true
}

func (r *Result) unknownArithmeticOperand(node syntax.Node, value string) bool {
	if value != "any" {
		return value == "unknown"
	}
	switch node := node.(type) {
	case *syntax.Identifier:
		binding := r.Bindings[node]
		if binding == nil {
			return true
		}
		if parameter, ok := binding.Declaration.(*syntax.Parameter); ok && parameter.TypeAnnotation == nil {
			switch parameter.Name.(type) {
			case *syntax.ArrayBinding, *syntax.ObjectBinding:
				return true
			}
		}
	case *syntax.Member:
		return r.unknownArithmeticOperand(node.Object, r.Types[node.Object])
	case *syntax.Binary:
		if node.Kind == syntax.BinaryExpression {
			return r.unknownArithmeticOperand(node.Left, r.Types[node.Left]) || r.unknownArithmeticOperand(node.Right, r.Types[node.Right])
		}
	}
	return false
}
