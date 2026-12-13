package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/syntax"
)

var runtimeInterfaces sync.Map

func runtimeInterfaceDeclarations(name string) []*syntax.Interface {
	if cached, found := runtimeInterfaces.Load(name); found {
		return cached.([]*syntax.Interface)
	}
	var interfaces []*syntax.Interface
	for _, source := range []string{vexascript.ECMAScriptDeclarations, vexascript.DOMDeclarations} {
		for _, part := range strings.Split(source, "\ninterface "+name)[1:] {
			if !strings.HasPrefix(part, " ") && !strings.HasPrefix(part, "<") {
				continue
			}
			body, _, found := strings.Cut(part, "\n}")
			if !found {
				continue
			}
			program := syntax.ParseDeclarations("interface " + name + body + "\n}")
			if program != nil && len(program.Body) == 1 {
				if declaration, ok := program.Body[0].(*syntax.Interface); ok {
					interfaces = append(interfaces, declaration)
				}
			}
		}
	}
	if len(interfaces) > 0 {
		runtimeInterfaces.Store(name, interfaces)
	}
	return interfaces
}

type RuntimeMember struct {
	Name     string
	Type     string
	Method   bool
	Computed bool
	Class    bool
}

func (r *Result) RuntimeMembers(receiver syntax.Node) []RuntimeMember {
	name, arguments := r.runtimeReceiver(receiver)
	return runtimeMembers(name, arguments, r.classes[name].Declaration != nil)
}

func (r *Result) receiverTypeWithArguments(receiver syntax.Node) string {
	if member := r.typeMembers[receiver]; member.scope != nil && member.name != "" {
		return member.scope.substituteArguments(member.name, make(map[aliasReference]bool))
	}
	return r.Types[receiver]
}

func (r *Result) runtimeReceiver(receiver syntax.Node) (string, []string) {
	textualType := r.receiverTypeWithArguments(receiver)
	if name := primitiveBox(textualType); name != "" {
		return name, nil
	}
	if id, ok := receiver.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.runtimeType != "" {
			return binding.runtimeType, nil
		}
	}
	if element, readOnly, array := arrayType(textualType); array {
		if readOnly {
			return "ReadonlyArray", []string{element}
		}
		return "Array", []string{element}
	}
	if member, ok := receiver.(*syntax.Member); ok && !member.Computed {
		if property, ok := member.Property.(*syntax.Identifier); ok && property.Name == "constructor" {
			class, _ := typeReference(r.TextualType(member.Object))
			if r.classes[class].Declaration != nil {
				return "Function", nil
			}
		}
	}
	return typeReference(assertedNonNullType(textualType))
}

func runtimeMembers(name string, arguments []string, class bool) []RuntimeMember {
	var result []RuntimeMember
	seen := make(map[string]bool)
	walkRuntimeMembers(name, arguments, func(node syntax.Node, replacements map[string]string) bool {
		var member RuntimeMember
		switch declaration := node.(type) {
		case *syntax.InterfaceProperty:
			member = RuntimeMember{Name: declaration.Name.Name, Type: declaration.TypeAnnotation.Name}
		case *syntax.InterfaceMethod:
			if declaration.ReturnType == nil {
				return true
			}
			signature := invocationSignature(declaration.Name.Name, genericSignatureOf(declaration), nil, nil)
			if class {
				for index, label := range signature.Parameters {
					parameter, annotation, _ := strings.Cut(label, ": ")
					signature.Parameters[index] = strings.TrimSuffix(strings.TrimPrefix(parameter, "..."), "?") + ": " + annotation
				}
			}
			member = RuntimeMember{Name: signature.Name, Type: "(" + strings.Join(signature.Parameters, ", ") + ") => " + signature.ReturnType, Method: true, Computed: declaration.Computed}
		default:
			return true
		}
		if (typeIdentifier(member.Name) || strings.HasPrefix(member.Name, "[")) && !seen[member.Name] {
			member.Type = substituteTypeNames(member.Type, replacements)
			member.Class = class
			result = append(result, member)
			seen[member.Name] = true
		}
		return true
	})
	return result
}

func walkRuntimeMembers(name string, arguments []string, visit func(syntax.Node, map[string]string) bool) {
	if !typeIdentifier(name) {
		return
	}
	seen := make(map[string]bool)
	var walk func(string, []string) bool
	walk = func(name string, arguments []string) bool {
		if seen[name] {
			return true
		}
		seen[name] = true
		for _, declaration := range runtimeInterfaceDeclarations(name) {
			replacements := make(map[string]string)
			for index, parameter := range declaration.TypeParameters {
				if index < len(arguments) {
					replacements[parameter.Name.Name] = arguments[index]
				}
			}
			for _, node := range declaration.Members {
				if !visit(node, replacements) {
					return false
				}
			}
			for _, parent := range declaration.ExtendsTypes {
				base, arguments := typeReference(substituteTypeNames(parent.Name, replacements))
				if !walk(base, arguments) {
					return false
				}
			}
		}
		return true
	}
	walk(name, arguments)
}
