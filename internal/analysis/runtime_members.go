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
	for _, part := range strings.Split(vexascript.ECMAScriptDeclarations, "\ninterface "+name)[1:] {
		if !strings.HasPrefix(part, " ") && !strings.HasPrefix(part, "<") {
			continue
		}
		body, _, found := strings.Cut(part, "\n}")
		if !found {
			continue
		}
		if program := syntax.ParseDeclarations("interface " + name + body + "\n}"); program != nil {
			if len(program.Body) == 1 {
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

func (r *Result) runtimeReceiver(receiver syntax.Node) (string, []string) {
	textualType := r.TextualType(receiver)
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
	return typeReference(textualType)
}

func runtimeMembers(name string, arguments []string, class bool) []RuntimeMember {
	if name == "" || !typeIdentifier(name) {
		return nil
	}
	var result []RuntimeMember
	seen := make(map[string]bool)
	for _, declaration := range runtimeInterfaceDeclarations(name) {
		replacements := make(map[string]string)
		for index, parameter := range declaration.TypeParameters {
			if index < len(arguments) {
				replacements[parameter.Name.Name] = arguments[index]
			}
		}
		for _, node := range declaration.Members {
			var member RuntimeMember
			switch declaration := node.(type) {
			case *syntax.InterfaceProperty:
				member = RuntimeMember{Name: declaration.Name.Name, Type: declaration.TypeAnnotation.Name}
			case *syntax.InterfaceMethod:
				if declaration.ReturnType == nil {
					continue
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
				continue
			}
			if (typeIdentifier(member.Name) || strings.HasPrefix(member.Name, "[")) && !seen[member.Name] {
				member.Type = substituteTypeNames(member.Type, replacements)
				member.Class = class
				result = append(result, member)
				seen[member.Name] = true
			}
		}
	}
	return result
}
