package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/syntax"
)

var domVariableBindings = sync.OnceValue(func() map[string]*Binding {
	bindings := make(map[string]*Binding)
	for line := range strings.SplitSeq(vexascript.DOMDeclarations, "\n") {
		declaration, variable := strings.CutPrefix(line, "declare var ")
		if !variable {
			continue
		}
		name, annotation, typed := strings.Cut(declaration, ":")
		annotation = strings.TrimSuffix(strings.TrimSpace(annotation), ";")
		if typed && typeIdentifier(name) && typeIdentifier(annotation) {
			bindings[name] = &Binding{Type: annotation, runtimeType: annotation, Kind: "var"}
		}
	}
	return bindings
})

func (r *Result) domInterfaceMember(receiver syntax.Node, property string, caller *scope) (typeMember, bool) {
	if !r.domLibrary {
		return typeMember{}, false
	}
	name, arguments := typeReference(assertedNonNullType(r.receiverTypeWithArguments(receiver)))
	if !domTypeNames()[name] {
		return typeMember{}, false
	}
	var result typeMember
	walkRuntimeMembers(name, arguments, func(node syntax.Node, replacements map[string]string) bool {
		switch declaration := node.(type) {
		case *syntax.InterfaceProperty:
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
	return result, result.scope != nil
}
