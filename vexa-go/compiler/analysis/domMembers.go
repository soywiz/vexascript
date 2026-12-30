package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

const globalThisIntersection = " & typeof globalThis"

var domGlobals = sync.OnceValue(func() *scope {
	globals := standardGlobals().child()
	bindings := globals.names
	name, instance, callable := "", "", false
	for line := range strings.SplitSeq(vexascript.DOMDeclarations, "\n") {
		if name != "" {
			member := strings.TrimSpace(line)
			if strings.HasPrefix(line, "}") {
				if instance != "" && !callable {
					bindings[name] = &Binding{Type: instance, Kind: "class"}
				}
				name, instance, callable = "", "", false
			} else if strings.HasPrefix(member, "(") || strings.HasPrefix(member, "<") {
				callable = true
			} else if instance == "" && (strings.HasPrefix(member, "new(") || strings.HasPrefix(member, "new ")) {
				if _, result, found := strings.Cut(member, "):"); found {
					instance = declarationWord(strings.TrimSpace(result))
				}
			}
			continue
		}
		declaration, variable := strings.CutPrefix(line, "declare var ")
		if !variable {
			if strings.HasPrefix(line, "declare function ") || strings.HasPrefix(line, "type ") && strings.HasSuffix(line, ";") {
				program := syntax.ParseDeclarations(line)
				if program != nil && len(program.Body) == 1 {
					switch node := program.Body[0].(type) {
					case *syntax.TypeAlias:
						globals.defineAlias(node.Name.Name, node)
					case *syntax.Function:
						if node.ReturnType != nil {
							bindings[node.Name.Name] = &Binding{Type: node.ReturnType.Name, Kind: "function", Declaration: node, declaredIn: globals}
						}
					}
				}
			}
			continue
		}
		binding, annotation, typed := strings.Cut(declaration, ":")
		annotation = strings.TrimSuffix(strings.TrimSpace(annotation), ";")
		runtimeType := strings.TrimSuffix(annotation, globalThisIntersection)
		if !typed || !typeIdentifier(binding) {
			continue
		}
		if annotation == "{" {
			name = binding
		} else if typeIdentifier(runtimeType) {
			bindings[binding] = &Binding{Type: annotation, runtimeType: runtimeType, Kind: "var"}
		}
	}
	return globals
})

// Return the closed DOM type on a definite miss. Extensions still get a
// chance to resolve the name before the checker reports a missing member.
func (r *Result) declaredRuntimeMember(receiver syntax.Node, property string, caller *scope) (typeMember, string) {
	// A global also exposes declarations outside the DOM interface. Keep
	// this information through aliases and only strip it for member lookup.
	annotation, global := strings.CutSuffix(assertedNonNullType(r.receiverTypeWithArguments(receiver)), globalThisIntersection)
	if field := primitiveMember(annotation, property).property; field != nil && field.TypeAnnotation != nil {
		return typeMember{name: field.TypeAnnotation.Name, scope: standardGlobals()}, ""
	}
	name, arguments := typeReference(annotation)
	dom := false
	switch name {
	case "Map", "ReadonlyMap", "Set", "ReadonlySet", "WeakMap", "WeakSet":
		if class, _ := caller.classType(name); class != nil || r.Interface(name) != nil || caller.importedType(name).Declaration != nil {
			return typeMember{}, ""
		}
	default:
		constructor := caller.lookup(name)
		if constructor == nil || !constructor.runtimeInstance {
			if !r.domLibrary || !domTypeNames()[name] {
				return typeMember{}, ""
			}
			dom = true
		} else if class, _ := caller.classType(name); class != nil || r.Interface(name) != nil || caller.importedType(name).Declaration != nil {
			return typeMember{}, ""
		}
	}
	var result typeMember
	open := global
	complete := walkRuntimeMembers(name, arguments, func(node syntax.Node, replacements map[string]string) bool {
		switch declaration := node.(type) {
		case *syntax.InterfaceProperty:
			if declaration.Name.Name == "[string]" {
				open = true
			}
			if declaration.Name.Name != property {
				return true
			}
			name := substituteTypeNames(declaration.TypeAnnotation.Name, replacements)
			if declaration.Optional {
				name = joinedTypeUnion([]string{name, "undefined"})
			}
			result = typeMember{name: name, scope: caller}
			return false
		case *syntax.InterfaceMethod:
			if declaration.Name.Name != property || declaration.ReturnType == nil {
				return true
			}
			origin := caller.child()
			if len(replacements) > 0 {
				origin.arguments = make(map[string]typeMember, len(replacements))
				for name, value := range replacements {
					origin.arguments[name] = typeMember{name: value, scope: caller}
				}
			}
			if result.method == nil {
				result = typeMember{name: "function", scope: origin, method: declaration}
			}
			for _, parameter := range declaration.TypeParameters {
				if parameter.DefaultType == nil {
					return true
				}
			}
			result = typeMember{name: "function", scope: origin, method: declaration}
			return false
		}
		return true
	})
	if !dom || !complete || open || result.scope != nil {
		return result, ""
	}
	// Instance declarations cannot establish the absence of a static member
	// or a member of an unrelated project type with the same name.
	if id, ok := receiver.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.Kind == "class" {
			return result, ""
		}
	}
	origin := r.expressionType(receiver, caller).scope
	if class, _ := origin.classType(name); origin == nil || class != nil || r.Interface(name) != nil || origin.importedType(name).Declaration != nil {
		return result, ""
	}
	if inherited, ok := boxedMembers()["Object"][property]; ok {
		if inherited.method != nil {
			result = typeMember{name: "function", scope: caller, method: inherited.method}
		}
		return result, ""
	}
	return result, name
}

// domIndexedReturn resolves DOM overloads whose return type is indexed by a
// literal tag name. Both the key constraint and result come from the declarations.
func (r *Result) domIndexedReturn(call *syntax.Call) string {
	if !r.domLibrary || len(call.Args) == 0 {
		return ""
	}
	member, ok := call.Callee.(*syntax.Member)
	if !ok || member.Computed {
		return ""
	}
	property, ok := member.Property.(*syntax.Identifier)
	if !ok {
		return ""
	}
	receiver, args := typeReference(assertedNonNullType(r.receiverTypeWithArguments(member.Object)))
	if !domTypeNames()[receiver] {
		return ""
	}
	literal, ok := call.Args[0].(*syntax.Literal)
	if !ok {
		return ""
	}
	tag, ok := literal.Value.(lexer.Text)
	if !ok {
		return ""
	}
	result := ""
	walkRuntimeMembers(receiver, args, func(node syntax.Node, _ map[string]string) bool {
		method, ok := node.(*syntax.InterfaceMethod)
		if !ok || method.Name.Name != property.Name || method.ReturnType == nil || len(method.TypeParameters) == 0 {
			return true
		}
		indexed, indexes := indexedType(method.ReturnType.Name)
		if len(indexes) != 1 || indexes[0] != method.TypeParameters[0].Name.Name {
			return true
		}
		for _, declaration := range runtimeInterfaceDeclarations(indexed) {
			for _, node := range declaration.Members {
				if field, ok := node.(*syntax.InterfaceProperty); ok && propertyKey(field.Name.Name) == tag.String() {
					result = field.TypeAnnotation.Name
					return false
				}
			}
		}
		return true
	})
	return result
}
