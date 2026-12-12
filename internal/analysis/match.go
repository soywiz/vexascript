package analysis

import "github.com/soywiz/vexascript/internal/syntax"

func (r *Result) bindMatchPattern(pattern *syntax.Pattern, s *scope) {
	if pattern == nil {
		return
	}
	if pattern.Name != nil {
		r.bind(s, pattern.Name, pattern.Name, "const", typeName(pattern.Type, "any"))
	}
	if pattern.Operand != nil {
		r.expression(pattern.Operand, s)
	}
	for _, element := range pattern.Elements {
		r.bindMatchPattern(element, s)
	}
	for _, field := range pattern.Properties {
		r.bindMatchPattern(field.Pattern, s)
	}
}
