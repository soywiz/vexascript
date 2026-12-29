package analysis

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

// ParameterNames reports the names of resolved callable parameters.
func (r *Result) ParameterNames(callee syntax.Node) []string {
	var identifier *syntax.Identifier
	switch node := callee.(type) {
	case *syntax.Identifier:
		identifier = node
	case *syntax.Member:
		if !node.Computed {
			identifier, _ = node.Property.(*syntax.Identifier)
		}
	}
	binding := r.Bindings[identifier]
	if binding == nil {
		return nil
	}
	return declaredParameterNames(binding.Declaration)
}

func declaredParameterNames(declaration syntax.Node) []string {
	var parameters []*syntax.Parameter
	switch node := declaration.(type) {
	case *syntax.Function:
		parameters = node.Parameters
	case *syntax.Method:
		parameters = node.Parameters
	case *syntax.Class:
		if node.PrimaryParameters != nil {
			names := make([]string, len(node.PrimaryParameters))
			for index, parameter := range node.PrimaryParameters {
				names[index] = parameter.Name.Name
			}
			return names
		}
		for _, member := range node.Members {
			if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
				parameters = method.Parameters
				break
			}
		}
	}
	names := make([]string, len(parameters))
	for index, parameter := range parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok {
			names[index] = name.Name
		}
	}
	return names
}
