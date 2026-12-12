package analysis

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type AbstractMemberDiagnostic struct {
	ClassName     string `json:"className"`
	BaseClassName string `json:"baseClassName"`
	MemberName    string `json:"memberName"`
}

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
			r.Issues = append(r.Issues, Issue{
				Code: "MYL2024", Range: class.Name.Location(),
				Message: fmt.Sprintf("Non-abstract class '%s' does not implement inherited abstract member '%s' from class '%s'",
					class.Name.Name, member.name, member.owner),
				Data: AbstractMemberDiagnostic{class.Name.Name, member.owner, member.name},
			})
		}
	}
}

type AbstractMemberSignature struct {
	Method     bool
	Parameters string
	ValueType  string
}

func (r *Result) AbstractMember(class *syntax.Class, diagnostic AbstractMemberDiagnostic) (AbstractMemberSignature, bool) {
	binding := r.Bindings[class.Name]
	if binding == nil {
		return AbstractMemberSignature{}, false
	}
	origin := binding.declaredIn
	visited := map[*syntax.Class]bool{class: true}
	var substitutions map[string]string
	for class.ExtendsType != nil {
		base, arguments := typeReference(substituteTypeNames(class.ExtendsType.Name, substitutions))
		parent, parentScope := origin.classType(base)
		if parent == nil || visited[parent] {
			break
		}
		visited[parent] = true
		substitutions = make(map[string]string, len(parent.TypeParameters))
		for index, parameter := range parent.TypeParameters {
			if index < len(arguments) {
				substitutions[parameter.Name.Name] = arguments[index]
			} else if parameter.DefaultType != nil {
				substitutions[parameter.Name.Name] = substituteTypeNames(parameter.DefaultType.Name, substitutions)
			}
		}
		if parent.Name.Name == diagnostic.BaseClassName {
			for _, member := range parent.Members {
				if name, abstract := abstractMemberName(member); abstract && name == diagnostic.MemberName {
					return abstractSignature(member, substitutions), true
				}
			}
		}
		class, origin = parent, parentScope
	}
	return AbstractMemberSignature{}, false
}

func abstractSignature(member syntax.Node, substitutions map[string]string) AbstractMemberSignature {
	switch declaration := member.(type) {
	case *syntax.Field:
		return AbstractMemberSignature{ValueType: substituteTypeNames(typeName(declaration.TypeAnnotation, "any"), substitutions)}
	case *syntax.Method:
		for _, parameter := range declaration.TypeParameters {
			delete(substitutions, parameter.Name.Name)
		}
		result := substituteTypeNames(typeName(declaration.ReturnType, "void"), substitutions)
		if declaration.Accessor != "" {
			return AbstractMemberSignature{ValueType: result}
		}
		var parameters []string
		for _, parameter := range declaration.Parameters {
			name, ok := parameter.Name.(*syntax.Identifier)
			if !ok {
				continue
			}
			label := name.Name
			if parameter.Optional || parameter.DefaultValue != nil || parameter.Rest {
				label += "?"
			}
			parameters = append(parameters, label+": "+substituteTypeNames(typeName(parameter.TypeAnnotation, "any"), substitutions))
		}
		return AbstractMemberSignature{Method: true, Parameters: strings.Join(parameters, ", "), ValueType: result}
	}
	return AbstractMemberSignature{}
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
