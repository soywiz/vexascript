package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (s *scope) bindingType(binding *Binding) string {
	for current := s; current != nil; current = current.parent {
		if narrowed := current.narrowed[binding]; narrowed != "" {
			return narrowed
		}
	}
	return binding.Type
}

func (r *Result) conditionScope(condition syntax.Node, parent *scope, truthy bool) *scope {
	local := parent.child()
	r.narrowCondition(condition, local, truthy)
	return local
}

func (r *Result) narrowCondition(condition syntax.Node, target *scope, truthy bool) {
	switch condition := condition.(type) {
	case *syntax.Unary:
		if condition.Operator == "!" {
			r.narrowCondition(condition.Argument, target, !truthy)
		}
	case *syntax.Identifier:
		if truthy {
			target.narrowBinding(r.Bindings[condition], func(member string) bool {
				return member != "null" && member != "undefined" && member != "void"
			})
		}
	case *syntax.Binary:
		switch condition.Operator {
		case "&&", "||":
			if truthy == (condition.Operator == "&&") {
				r.narrowCondition(condition.Left, target, truthy)
				r.narrowCondition(condition.Right, target, truthy)
			}
		case "==", "===", "!=", "!==":
			matches := truthy != (condition.Operator == "!=" || condition.Operator == "!==")
			name, _ := condition.Left.(*syntax.Identifier)
			checked := r.Types[condition.Right]
			if checked != "null" && checked != "undefined" {
				name, _ = condition.Right.(*syntax.Identifier)
				checked = r.Types[condition.Left]
			}
			if name != nil && (checked == "null" || checked == "undefined") {
				target.narrowBinding(r.Bindings[name], func(member string) bool { return (member == checked) == matches })
			}
		}
	}
}

func (s *scope) narrowBinding(binding *Binding, keep func(string) bool) {
	if binding == nil {
		return
	}
	prior := s.bindingType(binding)
	members := splitTypeList(prior, '|')
	if len(members) < 2 {
		return
	}
	var retained []string
	for _, member := range members {
		if keep(member) {
			retained = append(retained, member)
		}
	}
	if len(members) == len(retained) {
		return
	}
	selected := strings.Join(retained, " | ")
	if selected == "" {
		selected = "never"
	}
	if s.narrowed == nil {
		s.narrowed = make(map[*Binding]string)
	}
	s.narrowed[binding] = selected
}

func optionalTypeLabel(name string) string {
	members := splitTypeList(name, '|')
	if len(members) == 2 {
		if members[0] == "undefined" {
			return members[1] + "?"
		}
		if members[1] == "undefined" {
			return members[0] + "?"
		}
	}
	return name
}
