package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type flowReference struct {
	binding *Binding
	path    string
}

func (r *Result) flowReference(expression syntax.Node) flowReference {
	switch node := expression.(type) {
	case *syntax.Identifier:
		return flowReference{binding: r.Bindings[node]}
	case *syntax.Member:
		if property, ok := node.Property.(*syntax.Identifier); ok && !node.Computed && !node.Optional {
			reference := r.flowReference(node.Object)
			if reference.binding != nil {
				reference.path += "." + property.Name
				return reference
			}
		}
	case *syntax.NonNull:
		return r.flowReference(node.Expression)
	case *syntax.Assertion:
		return r.flowReference(node.Expression)
	}
	return flowReference{}
}

func (s *scope) memberNarrowing(reference flowReference) string {
	for current := s; current != nil; current = current.parent {
		if selected, exists := current.narrowedMembers[reference]; exists {
			return selected
		}
	}
	return ""
}

func (s *scope) setMemberNarrowing(reference flowReference, narrowed string) {
	if s.narrowedMembers == nil {
		s.narrowedMembers = make(map[flowReference]string)
	}
	s.narrowedMembers[reference] = narrowed
}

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
	case *syntax.Identifier, *syntax.Member:
		if truthy {
			r.narrowReference(condition, target, func(member string) bool {
				return member != "null" && member != "undefined" && member != "void"
			})
		}
	case *syntax.Is:
		if condition.Right.Kind == syntax.PatternType {
			r.narrowInstance(condition.Left, condition.Right.Type, target, truthy)
		}
	case *syntax.Binary:
		switch condition.Operator {
		case "instanceof":
			if class, ok := condition.Right.(*syntax.Identifier); ok {
				r.narrowInstance(condition.Left, class, target, truthy)
			}
		case "&&", "||":
			if truthy == (condition.Operator == "&&") {
				r.narrowCondition(condition.Left, target, truthy)
				r.narrowCondition(condition.Right, target, truthy)
			}
		case "==", "===", "!=", "!==":
			matches := truthy != (condition.Operator == "!=" || condition.Operator == "!==")
			expression := condition.Left
			checked := r.Types[condition.Right]
			if checked != "null" && checked != "undefined" {
				expression = condition.Right
				checked = r.Types[condition.Left]
			}
			if checked == "null" || checked == "undefined" {
				r.narrowReference(expression, target, func(member string) bool { return (member == checked) == matches })
			}
		}
	}
}

func (r *Result) narrowReference(expression syntax.Node, target *scope, keep func(string) bool) {
	reference := r.flowReference(expression)
	if reference.binding == nil {
		return
	}
	if reference.path == "" {
		target.narrowBinding(reference.binding, keep)
		return
	}
	prior := target.memberNarrowing(reference)
	if prior == "" {
		prior = r.Types[expression]
	}
	if selected := flowSelection(prior, keep); selected != "" {
		target.setMemberNarrowing(reference, selected)
	}
}

func (r *Result) narrowInstance(left syntax.Node, class *syntax.Identifier, target *scope, truthy bool) {
	name, identifier := left.(*syntax.Identifier)
	if !identifier {
		return
	}
	binding := r.Bindings[name]
	constructor := target.lookup(class.Name)
	if binding == nil || constructor == nil || constructor.Kind != "class" {
		return
	}
	checked := class.Name
	assignableClass := func(source, destination string) bool {
		return r.expressionAssignable(nil, source, destination) || classAssignable(source, target, destination, target)
	}
	if !truthy {
		target.narrowBinding(binding, func(member string) bool { return !assignableClass(member, checked) })
		return
	}
	if members := splitTypeList(target.bindingType(binding), '|'); len(members) > 1 {
		for _, member := range members {
			if assignableClass(checked, member) {
				target.narrowBindingTo(binding, checked)
				return
			}
		}
		checked = "never"
	}
	target.narrowBindingTo(binding, checked)
}

func (s *scope) narrowBinding(binding *Binding, keep func(string) bool) {
	if binding == nil {
		return
	}
	if narrowed := flowSelection(s.bindingType(binding), keep); narrowed != "" {
		s.narrowBindingTo(binding, narrowed)
	}
}

func flowSelection(prior string, keep func(string) bool) string {
	members := splitTypeList(prior, '|')
	if member, optional := strings.CutSuffix(prior, "?"); len(members) == 1 && optional {
		members = []string{member, "undefined"}
	}
	if len(members) < 2 {
		return ""
	}
	var retained []string
	for _, member := range members {
		if keep(member) {
			retained = append(retained, member)
		}
	}
	if len(members) == len(retained) {
		return ""
	}
	selected := strings.Join(retained, " | ")
	if selected == "" {
		selected = "never"
	}
	return selected
}

func (s *scope) narrowBindingTo(binding *Binding, selected string) {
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
