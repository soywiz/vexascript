package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (r *Result) narrowAssertionCall(call *syntax.Call, scope *scope) {
	signature, origin := r.assertionSignature(call.Callee, scope)
	if signature.returnType == nil {
		return
	}
	assertion, known := strings.CutPrefix(signature.returnType.Name, "asserts ")
	if !known {
		return
	}
	parameterName, asserted, typed := strings.Cut(assertion, " is ")
	var target syntax.Node
	if parameterName == "this" {
		if member, ok := call.Callee.(*syntax.Member); ok {
			target = member.Object
		}
	} else {
		for index, argument := range call.Args {
			parameter := callParameter(signature.parameters, argument, index)
			if parameter != nil && parameterDisplayName(parameter) == parameterName {
				target = argument
				if named, ok := argument.(*syntax.NamedArgument); ok {
					target = named.Value
				}
				break
			}
		}
	}
	if target == nil {
		return
	}
	if !typed {
		r.narrowCondition(target, scope, true)
		return
	}
	reference := r.flowReference(target)
	if reference.binding == nil {
		return
	}
	if member := r.typeMembers[call]; member.scope != nil {
		origin = member.scope
	}
	previous := r.expressionType(target, scope)
	assertedType := origin.resolveType(asserted)
	if previous.name != "" && previous.name != "any" && previous.name != "unknown" &&
		r.expressionAssignableIn(target, previous.name, assertedType, previous.scope, origin) {
		return
	}
	scope.setNarrowedType(reference, typeMember{name: assertedType, scope: origin})
}

func (r *Result) assertionSignature(callee syntax.Node, scope *scope) (genericSignature, *scope) {
	root, _ := importedCalleeName(callee)
	name := root
	if member, ok := callee.(*syntax.Member); ok && !member.Computed {
		name, _ = member.Property.(*syntax.Identifier)
	}
	if binding := r.Bindings[name]; binding != nil {
		if signature := genericSignatureOf(binding.Declaration); signature.returnType != nil {
			if binding.declaredIn != nil {
				scope = binding.declaredIn
			}
			return signature, scope
		}
	}
	return r.callSignature(callee, scope)
}
