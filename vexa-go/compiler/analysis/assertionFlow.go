package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
	target := callNarrowingTarget(call, signature, parameterName)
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

func callNarrowingTarget(call *syntax.Call, signature genericSignature, name string) syntax.Node {
	if name == "this" {
		if member, ok := call.Callee.(*syntax.Member); ok {
			return member.Object
		}
		return nil
	}
	for index, argument := range call.Args {
		parameter := callParameter(signature.parameters, argument, index)
		if parameter != nil && parameterDisplayName(parameter) == name {
			if named, ok := argument.(*syntax.NamedArgument); ok {
				return named.Value
			}
			return argument
		}
	}
	return nil
}

func (r *Result) narrowPredicateCall(call *syntax.Call, target *scope, truthy bool) {
	if !truthy && syntax.IsOptionalChain(call) {
		return
	}
	signature, origin := r.assertionSignature(call.Callee, target)
	if signature.returnType == nil || predicateResult(signature.returnType.Name) == "" {
		var found bool
		signature, origin, found = r.runtimePredicateSignature(call.Callee, target)
		if !found {
			return
		}
	}
	name, checked, _ := strings.Cut(signature.returnType.Name, " is ")
	expression := callNarrowingTarget(call, signature, name)
	reference := r.flowReference(expression)
	if reference.binding == nil {
		return
	}
	asserted := origin.resolveType(checked)
	comparable := asserted
	if asserted == "any[]" {
		comparable = "readonly any[]"
	}
	prior := target.narrowedType(reference)
	if prior.name == "" {
		prior = r.expressionType(expression, target)
	}
	if prior.name == "" {
		prior = typeMember{name: "any", scope: target}
	}
	resolved := prior.resolvedName(make(map[aliasReference]bool))
	if optional, found := strings.CutSuffix(resolved, "?"); found {
		resolved = unparenthesizedType(optional) + " | undefined"
	}
	var retained []string
	for _, member := range splitTypeList(resolved, '|') {
		if member == "any" || member == "unknown" {
			if truthy {
				member = asserted
			}
			retained = append(retained, member)
		} else if r.expressionAssignableIn(nil, member, comparable, prior.scope, origin) {
			if truthy {
				retained = append(retained, member)
			}
		} else if !truthy {
			retained = append(retained, member)
		} else if r.expressionAssignableIn(nil, asserted, member, origin, prior.scope) {
			retained = append(retained, asserted)
		}
	}
	narrowed := "never"
	if len(retained) > 0 {
		narrowed = joinedTypeUnion(retained)
	}
	target.setNarrowedType(reference, typeMember{name: narrowed, scope: prior.scope})
}

func (r *Result) runtimePredicateSignature(callee syntax.Node, caller *scope) (genericSignature, *scope, bool) {
	member, known := callee.(*syntax.Member)
	if !known || member.Computed {
		return genericSignature{}, nil, false
	}
	property, known := member.Property.(*syntax.Identifier)
	if !known || r.typeMembers[member].method != nil {
		return genericSignature{}, nil, false
	}
	receiver, arguments := r.runtimeReceiver(member.Object)
	if r.classes[receiver].Declaration != nil {
		return genericSignature{}, nil, false
	}
	var signature genericSignature
	origin := caller
	walkRuntimeMembers(receiver, arguments, func(node syntax.Node, substitutions map[string]string) bool {
		method, known := node.(*syntax.InterfaceMethod)
		if !known || method.Name.Name != property.Name || method.ReturnType == nil || predicateResult(method.ReturnType.Name) == "" {
			return true
		}
		signature = genericSignatureOf(method)
		if len(substitutions) > 0 {
			origin = caller.child()
			origin.arguments = make(map[string]typeMember, len(substitutions))
			for name, argument := range substitutions {
				origin.arguments[name] = typeMember{name: argument, scope: caller}
			}
		}
		return false
	})
	return signature, origin, signature.returnType != nil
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

func assertionLabel(member typeMember, fallback string) string {
	if _, callable := callableValueSignature(member); callable {
		return callableAssignmentLabel(member)
	}
	return optionalTypeLabel(fallback)
}

func (member typeMember) assertionBound() typeMember {
	parts := splitTypeList(member.name, '|')
	for index, name := range parts {
		if parameter, owner := member.scope.lexicalTypeParameter(name); parameter != nil && parameter.Constraint != nil {
			parts[index] = owner.resolveType(parameter.Constraint.Name)
		}
	}
	member.name = strings.Join(parts, " | ")
	return member
}

func (r *Result) assertionTypesOverlap(expression syntax.Node, from, to typeMember) bool {
	from, to = from.assertionBound(), to.assertionBound()
	if r.expressionAssignableIn(expression, from.name, to.name, from.scope, to.scope) ||
		r.expressionAssignableIn(nil, to.name, from.name, to.scope, from.scope) {
		return true
	}
	compatible, checked := r.callableAssignments(from, to)
	if !checked || compatible {
		return compatible
	}
	compatible, _ = r.callableAssignments(to, from)
	return compatible
}
