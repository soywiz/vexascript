package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func functionDeclarationType(binding *Binding) typeMember {
	switch binding.Declaration.(type) {
	case *syntax.Function, *syntax.Method:
	default:
		return typeMember{}
	}
	function := genericSignatureOf(binding.Declaration)
	if binding.overloaded || len(function.typeParameters) > 0 {
		return typeMember{}
	}
	typeRef := typeMember{name: binding.Type, scope: binding.declaredIn}
	contract := contractMember{method: true, parameters: function.parameters, typeRef: typeRef}
	return typeMember{name: contract.label(), scope: binding.declaredIn}
}

func callableValueSignature(member typeMember) (genericSignature, bool) {
	if member.scope == nil {
		return genericSignature{}, false
	}
	return callableSignatureFromText(member.comparisonType().name)
}

func callableSignatureFromText(name string) (genericSignature, bool) {
	receiver, body := splitReceiverFunctionType(name)
	parameters, result, callable := functionTypeParts(body)
	if !callable {
		receiver, body = splitReceiverFunctionType(unparenthesizedType(assertedNonNullType(name)))
		parameters, result, callable = functionTypeParts(body)
	}
	if !callable {
		return genericSignature{}, false
	}
	signature := genericSignature{returnType: &syntax.Identifier{Name: result}}
	if receiver != "" {
		signature.parameters = append(signature.parameters, &syntax.Parameter{
			Name: &syntax.Identifier{Name: "receiver"}, TypeAnnotation: &syntax.Identifier{Name: receiver},
		})
	}
	for index, parameter := range parameters {
		label, annotation := "arg"+strconv.Itoa(index), parameter
		if split := topLevelTypeIndex(parameter, ":"); split >= 0 {
			label, annotation = strings.TrimSpace(parameter[:split]), strings.TrimSpace(parameter[split+1:])
		}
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
	// A signature can still contain a result alias such as ReturnType<typeof f>.
	// Resolve each in its declaration scope before comparing the two results.
	result := (typeMember{name: supplied.returnType.Name, scope: source.scope}).comparisonType()
	expected := (typeMember{name: required.returnType.Name, scope: target.scope}).comparisonType()
	return r.expressionAssignableIn(nil, result.name, expected.name, result.scope, expected.scope), true
}
