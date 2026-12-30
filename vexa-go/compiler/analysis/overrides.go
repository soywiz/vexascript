package analysis

import (
	"fmt"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type overrideDiagnostic struct {
	ClassName  string `json:"className"`
	MemberName string `json:"memberName"`
}

type overrideTypeDiagnostic struct {
	AbstractMemberDiagnostic
	ExpectedType string `json:"expectedType"`
}

func explicitOverride(member syntax.Node) (*syntax.Identifier, bool) {
	switch member := member.(type) {
	case *syntax.Field:
		if member.Override {
			return member.Name, member.Static
		}
	case *syntax.Method:
		if member.Override {
			return member.Name, member.Static
		}
	}
	return nil, false
}

func (r *Result) checkExplicitOverrides(class *syntax.Class, origin *scope, inherited *supertypeMembers) {
	for _, member := range class.Members {
		name, static := explicitOverride(member)
		if name == nil {
			continue
		}
		if inherited.base != nil {
			expected, hasMember := r.classContractMember(inherited.base, inherited.scope, name.Name, static)
			if hasMember {
				if !inherited.scope.packageDependency {
					own, found := r.classContractMember(class, origin, name.Name, static)
					if found && !r.satisfiesMemberContract(own, expected) {
						expectedLabel := expected.label()
						r.addOverrideTypeIssue(CodeOverrideIncompatibleMember, name.Range, class.Name.Name, class.ExtendsType.Name, name.Name, expectedLabel,
							fmt.Sprintf("Member '%s' override type '%s' does not match base type '%s'", name.Name, own.label(), expectedLabel))
					}
				}
				continue
			}
		}
		if !static && inherited.interfaces[name.Name] {
			continue
		}
		switch {
		case inherited.base != nil:
			r.addIssue(name, CodeSemanticError, "Member '%s' cannot override because no member with that name exists in base type '%s'", name.Name, class.ExtendsType.Name)
		case class.ExtendsType == nil && len(class.ImplementsTypes) == 0:
			r.addIssue(name, CodeSemanticError, "Member '%s' cannot use 'override' because class '%s' does not extend another class", name.Name, class.Name.Name)
		default:
			r.addIssue(name, CodeSemanticError, "Member '%s' cannot override because no member with that name exists in the base class or implemented interfaces", name.Name)
		}
	}
}

func (r *Result) addOverrideTypeIssue(code string, span lexer.Range, class, base, member, expected, message string) {
	r.Issues = append(r.Issues, Issue{
		Code: code, Range: span, Message: message,
		Data: overrideTypeDiagnostic{AbstractMemberDiagnostic{class, base, member}, expected},
	})
}

func (r *Result) checkMissingOverrides(class *syntax.Class, inherited *supertypeMembers) {
	if class.TypeScript || class.Declared || class.ExtendsType == nil && len(class.ImplementsTypes) == 0 {
		return
	}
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
		if name != nil && (inherited.names[name.Name] || inherited.interfaces[name.Name]) {
			r.Issues = append(r.Issues, Issue{
				Code: CodeMissingOverrideModifier, Range: name.Range, Warning: true,
				Message: fmt.Sprintf("Member '%s' must be declared with 'override' because it overrides a member from a base class or interface", name.Name),
				Data:    overrideDiagnostic{ClassName: class.Name.Name, MemberName: name.Name},
			})
		}
	}
}

type abstractMember struct{ name, owner string }

type supertypeMembers struct {
	base              *syntax.Class
	scope             *scope
	names, interfaces map[string]bool
	requirements      []abstractMember
}

func (r *Result) checkClassContracts(class *syntax.Class, origin *scope) {
	inherited := supertypeMemberContext(class, origin)
	r.checkExplicitOverrides(class, origin, inherited)
	r.checkMissingOverrides(class, inherited)
	r.checkInterfaceContracts(class, origin)
	r.checkAbstractMembers(class, origin, inherited)
}

func supertypeMemberContext(class *syntax.Class, origin *scope) *supertypeMembers {
	parent, parentScope := origin.classType(origin.parentName(class))
	inherited := &supertypeMembers{base: parent, names: make(map[string]bool), interfaces: make(map[string]bool)}
	collectImplementedMemberNames(class, origin, parent == nil, inherited.interfaces)
	if parent == nil {
		return inherited
	}
	_, arguments := typeReference(class.ExtendsType.Name)
	inherited.scope = specializeClass(parent, parentScope, arguments, origin)

	// The nearest instance declaration wins, including an abstract redeclaration.
	visited := map[*syntax.Class]bool{class: true}
	for parent != nil && !visited[parent] {
		visited[parent] = true
		collectConcreteMembers(parent, parentScope, inherited.names)
		for _, member := range parent.Members {
			name, abstract := abstractMemberName(member)
			if abstract && !inherited.names[name] {
				inherited.names[name] = true
				if !parent.Declared {
					inherited.requirements = append(inherited.requirements, abstractMember{name, parent.Name.Name})
				}
			}
		}
		parent, parentScope = parentScope.classType(parent.BaseName())
	}
	return inherited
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
