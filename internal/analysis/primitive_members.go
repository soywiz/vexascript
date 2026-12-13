package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

var boxedMembers = sync.OnceValue(func() map[string]map[string]*syntax.InterfaceMethod {
	boxes := make(map[string]map[string]*syntax.InterfaceMethod)
	for _, name := range []string{"Object", "Number", "String", "Boolean", "BigInt", "Symbol"} {
		boxes[name] = make(map[string]*syntax.InterfaceMethod)
	}
	var members map[string]*syntax.InterfaceMethod
	for line := range strings.SplitSeq(vexascript.ECMAScriptDeclarations, "\n") {
		if header, ok := strings.CutPrefix(line, "interface "); ok {
			members = boxes[declarationWord(header)]
			continue
		}
		if strings.HasPrefix(line, "}") {
			members = nil
		}
		if members == nil {
			continue
		}
		member := strings.TrimSpace(line)
		member = strings.TrimPrefix(member, "readonly ")
		if member == "" || strings.ContainsRune("/*[(", rune(member[0])) {
			continue
		}
		name := declarationWord(member)
		if !typeIdentifier(name) {
			continue
		}
		if _, overloaded := members[name]; overloaded {
			members[name] = nil
			continue
		}
		members[name] = parsePrimitiveMethod(name, member)
	}
	return boxes
})

func parsePrimitiveMethod(name, declaration string) *syntax.InterfaceMethod {
	suffix := strings.TrimPrefix(declaration, name)
	if !strings.HasPrefix(suffix, "(") && !strings.HasPrefix(suffix, "<") {
		return nil
	}
	parsed, err := syntax.Parse("interface Box { "+declaration+" }", lexer.Options{TypeScript: true})
	if err != nil || len(parsed.Body) != 1 {
		return nil
	}
	box, ok := parsed.Body[0].(*syntax.Interface)
	if !ok || len(box.Members) != 1 {
		return nil
	}
	method, _ := box.Members[0].(*syntax.InterfaceMethod)
	return method
}

func primitiveBox(name string) string {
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
	box := primitiveBox(receiver)
	if box == "" {
		return nil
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
