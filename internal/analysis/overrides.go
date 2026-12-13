package analysis

import (
	"fmt"

	"github.com/soywiz/vexascript/internal/lexer"

	"github.com/soywiz/vexascript/internal/syntax"
)

type overrideDiagnostic struct {
	ClassName  string `json:"className"`
	MemberName string `json:"memberName"`
}

type overrideTypeDiagnostic struct {
	AbstractMemberDiagnostic
	ExpectedType string `json:"expectedType"`
}

func explicitOverride(member syntax.Node) *syntax.Identifier {
	switch member := member.(type) {
	case *syntax.Field:
		if member.Override {
			return member.Name
		}
	case *syntax.Method:
		if member.Override {
			return member.Name
		}
	}
	return nil
}

func (r *Result) checkExplicitOverrides(class *syntax.Class, origin *scope) {
	var names []*syntax.Identifier
	for _, member := range class.Members {
		if name := explicitOverride(member); name != nil {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return
	}
	base, baseScope := origin.classType(class.BaseName())
	var instance *scope
	if base != nil {
		_, arguments := typeReference(class.ExtendsType.Name)
		instance = specializeClass(base, baseScope, arguments, origin)
	}
	interfaceNames := make(map[string]bool)
	collectImplementedMemberNames(class, origin, base == nil, interfaceNames)
	for _, name := range names {
		if base != nil {
			expected, hasMember := r.classContractMember(base, instance, name.Name, make(map[*syntax.Class]bool))
			if hasMember {
				if !baseScope.packageDependency {
					own, found := r.classContractMember(class, origin, name.Name, make(map[*syntax.Class]bool))
					if found && !sameOverrideType(own, expected) {
						expectedLabel := expected.label()
						r.addOverrideTypeIssue("MYL2025", name.Range, class.Name.Name, class.ExtendsType.Name, name.Name, expectedLabel,
							fmt.Sprintf("Member '%s' override type '%s' does not match base type '%s'", name.Name, own.label(), expectedLabel))
					}
				}
				continue
			}
		}
		if interfaceNames[name.Name] {
			continue
		}
		switch {
		case base != nil:
			r.addIssue(name, "MYL2000", "Member '%s' cannot override because no member with that name exists in base type '%s'", name.Name, class.ExtendsType.Name)
		case class.ExtendsType == nil && len(class.ImplementsTypes) == 0:
			r.addIssue(name, "MYL2000", "Member '%s' cannot use 'override' because class '%s' does not extend another class", name.Name, class.Name.Name)
		default:
			r.addIssue(name, "MYL2000", "Member '%s' cannot override because no member with that name exists in the base class or implemented interfaces", name.Name)
		}
	}
}

func (r *Result) addOverrideTypeIssue(code string, span lexer.Range, class, base, member, expected, message string) {
	r.Issues = append(r.Issues, Issue{
		Code: code, Range: span, Message: message,
		Data: overrideTypeDiagnostic{AbstractMemberDiagnostic{class, base, member}, expected},
	})
}

func sameOverrideType(own, base contractMember) bool {
	if own.method != base.method || len(own.parameters) != len(base.parameters) {
		return false
	}
	for i, parameter := range own.parameters {
		expected := base.parameters[i]
		if optionalContractParameter(parameter) != optionalContractParameter(expected) || parameter.Rest != expected.Rest {
			return false
		}
		actualType := own.typeRef.scope.resolveType(typeName(parameter.TypeAnnotation, "unknown"))
		expectedType := base.typeRef.scope.resolveType(typeName(expected.TypeAnnotation, "unknown"))
		if actualType != expectedType {
			return false
		}
	}
	actual := own.typeRef.resolvedName(make(map[aliasReference]bool))
	expected := base.typeRef.resolvedName(make(map[aliasReference]bool))
	return actual == expected || actual == "unknown" || expected == "unknown"
}

func (r *Result) checkMissingOverrides(class *syntax.Class, origin *scope) {
	if class.TypeScript || class.Declared || class.ExtendsType == nil && len(class.ImplementsTypes) == 0 {
		return
	}
	inherited := supertypeMemberNames(class, origin)
	for _, member := range class.Members {
		var name *syntax.Identifier
		switch member := member.(type) {
		case *syntax.Field:
			if !member.Override && !member.Static && !member.Abstract {
				name = member.Name
			}
		case *syntax.Method:
			if !member.Override && !member.Static && !member.Abstract && member.Operator == "" && member.Name.Name != "constructor" {
				name = member.Name
			}
		}
		if name != nil && inherited[name.Name] {
			r.Issues = append(r.Issues, Issue{
				Code: "MYL2027", Range: name.Range, Warning: true,
				Message: fmt.Sprintf("Member '%s' must be declared with 'override' because it overrides a member from a base class or interface", name.Name),
				Data:    overrideDiagnostic{ClassName: class.Name.Name, MemberName: name.Name},
			})
		}
	}
}

func supertypeMemberNames(class *syntax.Class, origin *scope) map[string]bool {
	names := make(map[string]bool)
	classes := map[*syntax.Class]bool{class: true}
	parent, parentScope := origin.classType(class.BaseName())
	for current := parent; current != nil && !classes[current]; {
		classes[current] = true
		for _, member := range current.Members {
			if name, _ := abstractMemberName(member); name != "" {
				names[name] = true
			}
		}
		for _, parameter := range current.PrimaryParameters {
			names[parameter.Name.Name] = true
		}
		current, parentScope = parentScope.classType(current.BaseName())
	}
	collectImplementedMemberNames(class, origin, parent == nil, names)
	return names
}

func collectImplementedMemberNames(class *syntax.Class, origin *scope, extendsInterface bool, names map[string]bool) {
	interfaces := make(map[*syntax.Interface]bool)
	if extendsInterface && class.ExtendsType != nil {
		collectInterfaceMemberNames(class.ExtendsType.Name, origin, names, interfaces)
	}
	for _, implemented := range class.ImplementsTypes {
		collectInterfaceMemberNames(implemented.Name, origin, names, interfaces)
	}
}

func collectInterfaceMemberNames(name string, origin *scope, names map[string]bool, seen map[*syntax.Interface]bool) {
	base, _ := typeReference(name)
	for current := origin; current != nil; current = current.parent {
		alias, found := current.aliasAt(base)
		if !found {
			continue
		}
		declaration, ok := alias.definition.(*syntax.Interface)
		if !ok || seen[declaration] {
			return
		}
		seen[declaration] = true
		for _, member := range declaration.Members {
			switch member := member.(type) {
			case *syntax.InterfaceProperty:
				names[member.Name.Name] = true
			case *syntax.InterfaceMethod:
				names[member.Name.Name] = true
			}
		}
		for _, parent := range declaration.ExtendsTypes {
			collectInterfaceMemberNames(parent.Name, alias.scope, names, seen)
		}
		return
	}
}
