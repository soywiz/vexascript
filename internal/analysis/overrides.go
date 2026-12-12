package analysis

import (
	"fmt"

	"github.com/soywiz/vexascript/internal/syntax"
)

type overrideDiagnostic struct {
	ClassName  string `json:"className"`
	MemberName string `json:"memberName"`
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
	interfaces := make(map[*syntax.Interface]bool)
	if parent == nil && class.ExtendsType != nil {
		collectInterfaceMemberNames(class.ExtendsType.Name, origin, names, interfaces)
	}
	for _, implemented := range class.ImplementsTypes {
		collectInterfaceMemberNames(implemented.Name, origin, names, interfaces)
	}
	return names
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
