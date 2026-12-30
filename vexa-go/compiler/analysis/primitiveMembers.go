package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type boxedMember struct {
	method     *syntax.InterfaceMethod
	returnType *syntax.Identifier
	property   *syntax.InterfaceProperty
}

var boxedMembers = sync.OnceValue(func() map[string]map[string]boxedMember {
	boxes := make(map[string]map[string]boxedMember)
	for _, box := range []string{"Object", "Number", "String", "Boolean", "BigInt", "Symbol"} {
		members := make(map[string]boxedMember)
		boxes[box] = members
		for _, declaration := range runtimeInterfaceDeclarations(box) {
			for _, node := range declaration.Members {
				var name string
				var member boxedMember
				switch candidate := node.(type) {
				case *syntax.InterfaceMethod:
					name = candidate.Name.Name
					member.method = candidate
					if len(candidate.TypeParameters) == 0 {
						member.returnType = candidate.ReturnType
					}
				case *syntax.InterfaceProperty:
					name = candidate.Name.Name
					member.property = candidate
				}
				if !typeIdentifier(name) {
					continue
				}
				if previous, overloaded := members[name]; overloaded {
					member.method = nil
					if previous.returnType == nil || member.returnType == nil || previous.returnType.Name != member.returnType.Name {
						member.returnType = nil
					}
				}
				members[name] = member
			}
		}
	}
	return boxes
})

func primitiveBox(name string) string {
	// A union can share one runtime declaration only when every branch
	// has the same boxed interface. Keep mixed receivers distinct.
	if strings.Contains(name, "|") {
		if parts := splitTypeList(name, '|'); len(parts) > 1 {
			box := primitiveBox(parts[0])
			for _, part := range parts[1:] {
				if box == "" || primitiveBox(part) != box {
					return ""
				}
			}
			return box
		}
	}
	switch primitiveType(name) {
	case "int", "number":
		return "Number"
	case "bigint", "long":
		return "BigInt"
	case "string":
		return "String"
	case "boolean":
		return "Boolean"
	default:
		if name == "symbol" {
			return "Symbol"
		}
	}
	return ""
}

func primitiveMethod(receiver, name string) *syntax.InterfaceMethod {
	return primitiveMember(receiver, name).method
}

func primitiveMember(receiver, name string) boxedMember {
	box := primitiveBox(receiver)
	if box == "" {
		return boxedMember{}
	}
	boxes := boxedMembers()
	if member, exists := boxes[box][name]; exists {
		return member
	}
	return boxes["Object"][name]
}

func (r *Result) runtimeGlobalMethod(receiver syntax.Node, name string) *syntax.InterfaceMethod {
	methods := r.runtimeGlobalOverloads(receiver, name)
	if len(methods) != 1 {
		return nil
	}
	return methods[0]
}

func (r *Result) runtimeGlobalOverloads(receiver syntax.Node, name string) []*syntax.InterfaceMethod {
	id, ok := receiver.(*syntax.Identifier)
	if !ok {
		return nil
	}
	binding := r.Bindings[id]
	if binding == nil || binding != standardGlobals().names[id.Name] || binding.runtimeType == "" {
		return nil
	}
	var signatures []*syntax.InterfaceMethod
	for _, declaration := range runtimeInterfaceDeclarations(binding.runtimeType) {
		for _, member := range declaration.Members {
			if method, ok := member.(*syntax.InterfaceMethod); ok && method.Name.Name == name {
				signatures = append(signatures, method)
			}
		}
	}
	return signatures
}

func missingPrimitiveMember(receiver, name string) bool {
	boxes := boxedMembers()
	if _, exists := boxes["Object"][name]; exists {
		return false
	}
	missing := false
	for _, member := range splitTypeList(receiver, '|') {
		box := primitiveBox(member)
		if box == "" {
			return false
		}
		_, exists := boxes[box][name]
		missing = missing || !exists
	}
	return missing
}
