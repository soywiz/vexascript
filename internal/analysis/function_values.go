package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func functionDeclarationType(binding *Binding) typeMember {
	function, local := binding.Declaration.(*syntax.Function)
	if !local || binding.overloaded || len(function.TypeParameters) > 0 {
		return typeMember{}
	}
	typeRef := typeMember{name: binding.Type, scope: binding.declaredIn}
	contract := contractMember{method: true, parameters: function.Parameters, typeRef: typeRef}
	return typeMember{name: contract.label(), scope: binding.declaredIn}
}

func callableValueSignature(member typeMember) (genericSignature, bool) {
	if member.scope == nil {
		return genericSignature{}, false
	}
	member = member.comparisonType()
	parameters, result, callable := functionTypeParts(member.name)
	if !callable {
		parameters, result, callable = functionTypeParts(unparenthesizedType(assertedNonNullType(member.name)))
	}
	if !callable {
		return genericSignature{}, false
	}
	signature := genericSignature{returnType: &syntax.Identifier{Name: result}}
	for _, parameter := range parameters {
		label, annotation, annotated := strings.Cut(parameter, ":")
		if !annotated {
			return genericSignature{}, false
		}
		label = strings.TrimSpace(label)
		if label == "this" {
			continue
		}
		label, rest := strings.CutPrefix(label, "...")
		label, optional := strings.CutSuffix(label, "?")
		signature.parameters = append(signature.parameters, &syntax.Parameter{
			Name:           &syntax.Identifier{Name: label},
			TypeAnnotation: &syntax.Identifier{Name: strings.TrimSpace(annotation)},
			Rest:           rest, Optional: optional,
		})
	}
	return signature, true
}

func callableAssignmentLabel(member typeMember) string {
	signature, _ := callableValueSignature(member)
	return contractMember{
		method: true, parameters: signature.parameters,
		typeRef: typeMember{name: signature.returnType.Name, scope: member.scope},
	}.label()
}

func (r *Result) callableAssignments(source, target typeMember) (bool, bool) {
	supplied, callable := callableValueSignature(source)
	if !callable {
		return false, false
	}
	required, callable := callableValueSignature(target)
	if !callable {
		return false, false
	}
	if len(required.parameters) == 0 && (required.returnType.Name == "void" || required.returnType.Name == "undefined") {
		return true, true
	}
	count := 0
	for _, parameter := range supplied.parameters {
		if !optionalContractParameter(parameter) {
			count++
		}
	}
	if count > len(required.parameters) {
		return false, true
	}
	for index := 0; index < min(len(required.parameters), len(supplied.parameters)); index++ {
		actual, expected := supplied.parameters[index], required.parameters[index]
		if optionalContractParameter(expected) && !optionalContractParameter(actual) {
			return false, true
		}
		from, to := actual.TypeAnnotation.Name, expected.TypeAnnotation.Name
		if !r.expressionAssignableIn(nil, from, to, source.scope, target.scope) &&
			!r.expressionAssignableIn(nil, to, from, target.scope, source.scope) {
			return false, true
		}
	}
	return r.expressionAssignableIn(nil, supplied.returnType.Name, required.returnType.Name, source.scope, target.scope), true
}
