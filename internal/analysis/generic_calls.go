package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type genericSignature struct {
	parameters     []*syntax.Parameter
	typeParameters []*syntax.TypeParameter
	returnType     *syntax.Identifier
	async          bool
}

func genericSignatureOf(node syntax.Node) genericSignature {
	switch declaration := node.(type) {
	case *syntax.Function:
		return genericSignature{declaration.Parameters, declaration.TypeParameters, declaration.ReturnType, declaration.Async || declaration.Sync}
	case *syntax.Method:
		return genericSignature{declaration.Parameters, declaration.TypeParameters, declaration.ReturnType, declaration.Async || declaration.Sync}
	}
	return genericSignature{}
}

func (r *Result) genericCallResult(call *syntax.Call, signature genericSignature, origin, caller *scope) (string, bool) {
	if signature.returnType == nil || len(signature.typeParameters) == 0 {
		return "", false
	}
	arguments := make(map[string]string, len(signature.typeParameters))
	for i, parameter := range signature.typeParameters {
		argument := ""
		if i < len(call.TypeArguments) {
			argument = caller.resolveType(call.TypeArguments[i].Name)
		}
		arguments[parameter.Name.Name] = argument
	}
	for i, arg := range call.Args {
		parameter := callParameter(signature.parameters, arg, i)
		if parameter != nil && parameter.TypeAnnotation != nil {
			expected := parameter.TypeAnnotation.Name
			if parameter.Rest {
				expected = strings.TrimSuffix(expected, "[]")
			}
			inferCallArgument(expected, r.inferenceType(arg), arguments)
		}
	}
	for _, parameter := range signature.typeParameters {
		name := parameter.Name.Name
		if arguments[name] == "" {
			if parameter.DefaultType == nil {
				return "", false
			}
			arguments[name] = origin.resolveType(substituteTypeNames(parameter.DefaultType.Name, arguments))
		}
	}
	result := origin.resolveType(substituteTypeNames(signature.returnType.Name, arguments))
	return callableResult(result, signature.async), true
}

func callParameter(parameters []*syntax.Parameter, argument syntax.Node, index int) *syntax.Parameter {
	if named, ok := argument.(*syntax.NamedArgument); ok {
		for _, parameter := range parameters {
			if name, ok := parameter.Name.(*syntax.Identifier); ok && name.Name == named.Name.Name {
				return parameter
			}
		}
		return nil
	}
	if index < len(parameters) {
		return parameters[index]
	}
	if len(parameters) > 0 && parameters[len(parameters)-1].Rest {
		return parameters[len(parameters)-1]
	}
	return nil
}

func inferCallArgument(pattern, value string, arguments map[string]string) {
	if prior, parameter := arguments[pattern]; parameter {
		if prior == "" {
			arguments[pattern] = value
		}
		return
	}
	if element, array := strings.CutSuffix(pattern, "[]"); array {
		if actual, array := strings.CutSuffix(value, "[]"); array {
			inferCallArgument(element, actual, arguments)
		}
		return
	}
	base, nested, generic := strings.Cut(pattern, "<")
	actualBase, actual, actualGeneric := strings.Cut(value, "<")
	if generic && actualGeneric && base == actualBase && strings.HasSuffix(nested, ">") && strings.HasSuffix(actual, ">") {
		expected := splitTypeList(strings.TrimSuffix(nested, ">"), ',')
		provided := splitTypeList(strings.TrimSuffix(actual, ">"), ',')
		for i := 0; i < min(len(expected), len(provided)); i++ {
			inferCallArgument(expected[i], provided[i], arguments)
		}
	}
}

func (r *Result) inferenceType(argument syntax.Node) string {
	switch argument := argument.(type) {
	case *syntax.NamedArgument:
		return r.inferenceType(argument.Value)
	case *syntax.Object:
		fields := make([]string, 0, len(argument.Properties))
		for _, property := range argument.Properties {
			field, ok := property.(*syntax.ObjectEntry)
			if !ok || field.Computed {
				return r.Types[argument]
			}
			var key string
			switch name := field.Key.(type) {
			case *syntax.Identifier:
				key = name.Name
			case *syntax.Literal:
				if text, ok := name.Value.(lexer.Text); ok {
					quoted, _ := text.MarshalJSON()
					key = string(quoted)
				}
			}
			if key == "" {
				return r.Types[argument]
			}
			fields = append(fields, key+": "+r.inferenceType(field.Value))
		}
		if len(fields) == 0 {
			return "{}"
		}
		return "{ " + strings.Join(fields, ", ") + " }"
	default:
		return r.Types[argument]
	}
}

func (r *Result) callSignature(node syntax.Node, s *scope) (genericSignature, *scope) {
	var name *syntax.Identifier
	switch node := node.(type) {
	case *syntax.Identifier:
		name = node
	case *syntax.Member:
		if !node.Computed {
			name, _ = node.Property.(*syntax.Identifier)
		}
	}
	if binding := r.Bindings[name]; binding != nil {
		if signature := genericSignatureOf(binding.Declaration); len(signature.typeParameters) > 0 {
			return signature, s
		}
	}
	root, path := importedCalleeName(node)
	if binding := r.Bindings[root]; binding != nil {
		if _, imported := binding.Declaration.(*syntax.Import); imported {
			for owner := s; owner != nil; owner = owner.parent {
				item := owner.importedType(path)
				if signature := genericSignatureOf(item.Declaration); len(signature.typeParameters) > 0 {
					return signature, owner.importScope(item)
				}
			}
		}
	}
	return genericSignature{}, s
}

func importedCalleeName(node syntax.Node) (*syntax.Identifier, string) {
	switch node := node.(type) {
	case *syntax.Identifier:
		return node, node.Name
	case *syntax.Member:
		if name, ok := node.Property.(*syntax.Identifier); ok && !node.Computed {
			if root, path := importedCalleeName(node.Object); root != nil {
				return root, path + "." + name.Name
			}
		}
	}
	return nil, ""
}
