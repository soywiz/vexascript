package analysis

import "github.com/soywiz/vexascript/internal/syntax"

func (r *Result) checkAbstractConstruction(callee syntax.Node) {
	name, identifier := callee.(*syntax.Identifier)
	if !identifier {
		return
	}
	if binding := r.Bindings[name]; binding != nil && binding.Kind == "class" {
		if class := r.classes[binding.Type].Declaration; class != nil && class.Abstract {
			r.addIssue(name, "MYL2000", "Cannot instantiate abstract class '%s'", class.Name.Name)
		}
	}
}

func (r *Result) checkAbstractMembers(class *syntax.Class, origin *scope) {
	if class.Abstract || class.Declared || class.ExtendsType == nil {
		return
	}
	parent, parentScope := origin.classType(class.BaseName())
	if parent == nil {
		return
	}
	concrete := make(map[string]bool)
	collectConcreteMembers(class, origin, concrete)
	type abstractMember struct{ name, owner string }
	var requirements []abstractMember
	required := make(map[string]bool)
	visited := map[*syntax.Class]bool{class: true}
	for parent != nil && !visited[parent] {
		visited[parent] = true
		collectConcreteMembers(parent, parentScope, concrete)
		if !parent.Declared {
			for _, member := range parent.Members {
				name, abstract := abstractMemberName(member)
				if abstract && !required[name] {
					required[name] = true
					requirements = append(requirements, abstractMember{name, parent.Name.Name})
				}
			}
		}
		parent, parentScope = parentScope.classType(parent.BaseName())
	}
	for _, member := range requirements {
		if !concrete[member.name] {
			r.addIssue(class.Name, "MYL2024", "Non-abstract class '%s' does not implement inherited abstract member '%s' from class '%s'",
				class.Name.Name, member.name, member.owner)
		}
	}
}

func collectConcreteMembers(class *syntax.Class, scope *scope, names map[string]bool) {
	for _, parameter := range class.PrimaryParameters {
		names[parameter.Name.Name] = true
	}
	for _, member := range class.Members {
		if name, abstract := abstractMemberName(member); name != "" && !abstract {
			names[name] = true
		}
	}
	for _, delegate := range class.Delegates {
		if shape, known := (typeMember{name: delegate.TypeAnnotation.Name, scope: scope}).record(make(map[aliasReference]bool)); known {
			for _, field := range shape.fields {
				names[field.name] = true
			}
		}
	}
}

func abstractMemberName(member syntax.Node) (string, bool) {
	switch member := member.(type) {
	case *syntax.Field:
		return member.Name.Name, member.Abstract
	case *syntax.Method:
		return member.Name.Name, member.Abstract
	default:
		return "", false
	}
}
