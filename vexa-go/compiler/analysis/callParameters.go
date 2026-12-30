package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// ParameterNames resolves the declaration once for both emission and inlay hints.
// A known overload set has no single parameter order and suppresses hint fallback.
func (r *Result) ParameterNames(callee syntax.Node) []string {
	item, owner := r.importedCalleeType(callee, nil)
	if len(item.AmbientSignatures) > 1 {
		return []string{}
	}
	declaration := item.Declaration
	if declaration == nil {
		name, _ := callee.(*syntax.Identifier)
		if member, ok := callee.(*syntax.Member); ok && !member.Computed {
			name, _ = member.Property.(*syntax.Identifier)
		}
		binding := r.Bindings[name]
		if binding == nil {
			return nil
		}
		declaration, owner = binding.Declaration, binding.declaredIn
	}
	if class, ok := declaration.(*syntax.Class); ok {
		parameters, _ := r.resolvedConstructorParameters(class, owner, item)
		return declaredParameterNames(parameters)
	}
	return declaredParameterNames(genericSignatureOf(declaration).parameters)
}

func declaredParameterNames(parameters []*syntax.Parameter) []string {
	if len(parameters) == 0 {
		return nil
	}
	names := make([]string, len(parameters))
	for index, parameter := range parameters {
		names[index] = bindingNameText(parameter.Name)
	}
	return names
}

func (r *Result) resolvedConstructorParameters(class *syntax.Class, origin *scope, imported TypeImport) ([]*syntax.Parameter, *scope) {
	if parameters, known := classConstructorParameters(class); known || class.ExtendsType == nil {
		return syntax.ValueParameters(parameters), nil
	}
	if imported.Declaration != nil {
		origin = origin.importScope(imported)
	}
	parameters, specialized, _ := r.inheritedClassConstructor(class, origin)
	return syntax.ValueParameters(parameters), specialized
}

// ConstructorParameterLabels uses the same inherited slots as named argument emission.
func (r *Result) ConstructorParameterLabels(callee syntax.Node, class *syntax.Class) []string {
	item, origin := r.importedCalleeType(callee, nil)
	if origin == nil {
		if binding := r.Bindings[class.Name]; binding != nil {
			origin = binding.declaredIn
		}
	}
	parameters, specialized := r.resolvedConstructorParameters(class, origin, item)
	return invocationSignature(class.Name.Name, genericSignature{parameters: parameters}, specialized, nil).Parameters
}

func (r *Result) inheritedClassConstructor(class *syntax.Class, origin *scope) ([]*syntax.Parameter, *scope, bool) {
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] && class.ExtendsType != nil {
		seen[class] = true
		if slices.ContainsFunc(class.Members, func(member syntax.Node) bool {
			method, ok := member.(*syntax.Method)
			return ok && method.Name.Name == "constructor"
		}) {
			break
		}
		name := class.ExtendsType.Name
		if factory := r.BaseFactories[class.ExtendsType]; factory != nil {
			name = strings.TrimPrefix(r.Types[factory], "typeof ")
		} else if class.ExtendsArguments != nil {
			break
		}
		base, arguments := typeReference(name)
		parent, parentScope := origin.classType(base)
		if parent == nil {
			break
		}
		origin = specializeClass(parent, parentScope, arguments, origin)
		class = parent
		if parameters, known := classConstructorParameters(class); known {
			return parameters, origin, true
		}
	}
	return nil, nil, false
}

func classConstructorParameters(class *syntax.Class) ([]*syntax.Parameter, bool) {
	var constructor *syntax.Method
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			if constructor != nil {
				return nil, false
			}
			constructor = method
		}
	}
	if class.PrimaryParameters != nil {
		parameters := make([]*syntax.Parameter, len(class.PrimaryParameters))
		for i, parameter := range class.PrimaryParameters {
			parameters[i] = &syntax.Parameter{
				Base: parameter.Base, Name: parameter.Name, TypeAnnotation: parameter.TypeAnnotation, DefaultValue: parameter.DefaultValue,
			}
		}
		return parameters, true
	}
	if constructor != nil {
		return constructor.Parameters, true
	}
	return nil, !class.Declared && class.ExtendsType == nil
}
