package analysis

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

func (r *Result) bindMatchPattern(pattern *syntax.Pattern, s *scope) {
	if pattern == nil {
		return
	}
	if pattern.Name != nil {
		r.bind(s, pattern.Name, pattern.Name, "const", typeName(pattern.Type, "any"))
	}
	if pattern.Kind == syntax.PatternSpread {
		r.addIssue(pattern.Operand, CodeSemanticError, "Array rest bindings are not supported; use a standalone '...' wildcard")
		return
	}
	if pattern.Kind == syntax.PatternType && syntax.PrimitiveMatcher(pattern.Type.Name) == "" {
		r.expression(pattern.Type, s)
	}
	if regex, ok := pattern.Operand.(*syntax.RegExp); ok {
		switch regex.Flags {
		case "", "g", "i", "gi", "ig":
		default:
			r.addIssue(regex, CodeSemanticError, "Regular-expression matcher patterns only support the portable 'g' and 'i' flags")
		}
	}
	if pattern.Operand != nil {
		r.expression(pattern.Operand, s)
	}
	for _, element := range pattern.Elements {
		r.bindMatchPattern(element, s)
	}
	for _, field := range pattern.Properties {
		if field.Spread != nil {
			r.addIssue(field.Spread, CodeSemanticError, "Object rest patterns are not supported yet")
			continue
		}
		if field.Computed {
			r.expression(field.KeyNode, s)
			r.addIssue(field.KeyNode, CodeSemanticError, "Computed object keys are not supported in matcher patterns yet")
		}
		r.bindMatchPattern(field.Pattern, s)
	}
}
