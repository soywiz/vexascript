package analysis

import (
	"iter"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Overload struct {
	Function    *syntax.Function
	RuntimeName string
	Type        string
}

type OverloadImport struct {
	Exported string
	Local    string
}

func (r *Result) declareOverloads(body []syntax.Node, s *scope) {
	groups := make(map[string][]*syntax.Function)
	for _, statement := range body {
		if fn, ok := declaration(statement).(*syntax.Function); ok && fn.ReceiverType == nil && !fn.Declared {
			groups[fn.Name.Name] = append(groups[fn.Name.Name], fn)
		}
	}
	for name, functions := range groups {
		if len(functions) < 2 {
			continue
		}
		binding := s.names[name]
		// Signature-only declarations describe the public calls to a single
		// implementation. Its broader parameter types are private to the body.
		var implementations, signatures []*syntax.Function
		for _, fn := range functions {
			if fn.MissingBody {
				signatures = append(signatures, fn)
			} else {
				implementations = append(implementations, fn)
			}
		}
		if len(implementations) == 0 {
			continue
		}
		if len(implementations) > 1 {
			signatures = implementations
		}
		for _, fn := range signatures {
			runtime := ""
			if !fn.MissingBody {
				runtime = fn.OverloadName(name)
				r.OverloadedFunctions[fn] = runtime
			}
			result := s.annotationType(fn.ReturnType, "any")
			r.overloads[binding] = append(r.overloads[binding], Overload{
				Function: fn, RuntimeName: runtime, Type: callableResult(result, fn.Async || fn.Sync, fn.Generator),
			})
		}
	}
}

func (r *Result) bindOverloadImport(binding *Binding, overloads []Overload) {
	for _, overload := range overloads {
		if overload.RuntimeName != "" {
			local := overload.Function.OverloadName(binding.Name.Name)
			r.ImportedOverloads[binding.Name] = append(r.ImportedOverloads[binding.Name], OverloadImport{overload.RuntimeName, local})
			overload.RuntimeName = local
		}
		r.overloads[binding] = append(r.overloads[binding], overload)
	}
}

func (r *Result) resolveOverload(binding *Binding, call *syntax.Call, caller *scope) (Overload, bool) {
	args := call.Args
	var fallback, widest Overload
	var arityFallback Overload
	for _, overload := range r.overloads[binding] {
		types := overload.Function.TypeParameters
		if len(call.TypeArguments) > len(types) {
			if widest.Function == nil || len(types) > len(widest.Function.TypeParameters) {
				widest = overload
			}
			continue
		}
		parameters := overload.Function.Parameters
		if fallback.Function == nil && (len(parameters) == len(args) || len(call.TypeArguments) > 0) {
			fallback = overload
		}
		required := 0
		rest := false
		for _, parameter := range parameters {
			if parameter.Rest {
				rest = true
			} else if !parameter.Optional && parameter.DefaultValue == nil {
				required++
			}
		}
		if len(args) < required || !rest && len(args) > len(parameters) {
			if overload.Function.MissingBody && (arityFallback.Function == nil ||
				len(args) > len(parameters) && r.matchesArguments(parameters, args[:len(parameters)], caller, binding.declaredIn)) {
				arityFallback = overload
			}
			continue
		}
		if len(call.TypeArguments) > 0 && len(call.TypeArguments) == len(types) {
			origin := explicitCallTypes(types, call.TypeArguments, caller, caller)
			if r.matchesArguments(parameters, args, caller, origin) {
				return overload, true
			}
		} else if overload.Function.MissingBody {
			if fallback.Function == nil {
				fallback = overload
			}
			if r.matchesArguments(parameters, args, caller, binding.declaredIn) {
				return overload, true
			}
		} else if r.matchesOverload(parameters, args) {
			return overload, true
		}
	}
	if fallback.Function == nil && arityFallback.Function != nil {
		return arityFallback, false
	}
	if fallback.Function == nil {
		return widest, false
	}
	return fallback, false
}

func (r *Result) matchesOverload(parameters []*syntax.Parameter, args []syntax.Node) bool {
	position := 0
	for _, argument := range args {
		index := position
		if named, ok := argument.(*syntax.NamedArgument); ok {
			index = -1
			for i, parameter := range parameters {
				if name, ok := parameter.Name.(*syntax.Identifier); ok && name.Name == named.Name.Name {
					index = i
					break
				}
			}
		} else {
			position++
		}
		if index < 0 {
			return false
		}
		parameter := parameters[min(index, len(parameters)-1)]
		expected := typeName(parameter.TypeAnnotation, "any")
		if parameter.Rest {
			expected = strings.TrimSuffix(expected, "[]")
		}
		if !assignable(r.Types[argument], expected) {
			return false
		}
	}
	return true
}

// Member lookup returns the first declaration. The supplied values or
// explicit type arguments may require a later signature on that interface.
func (r *Result) alternateInterfaceSignature(call *syntax.Call, caller *scope) (genericSignature, *scope) {
	receiver, name := call.Callee, "call"
	if member, ok := receiver.(*syntax.Member); ok && !member.Computed {
		property, ok := member.Property.(*syntax.Identifier)
		if !ok {
			return genericSignature{}, nil
		}
		receiver, name = member.Object, property.Name
	}
	return interfaceSignature(r.expressionType(receiver, caller), name, call, false)
}

func interfaceSignature(value typeMember, name string, call *syntax.Call, callable bool) (genericSignature, *scope) {
	base, args := typeReference(value.name)
	for owner := value.scope; owner != nil; owner = owner.parent {
		alias, found := owner.aliasAt(base)
		if !found {
			continue
		}
		if alias.object == nil {
			break
		}
		origin, valid := alias.specialize(value.scope, args, make(map[aliasReference]bool))
		if !valid {
			break
		}
		for _, item := range alias.object.Members {
			method, ok := item.(*syntax.InterfaceMethod)
			if !ok || method.Computed || method.Name.Name != name || len(method.TypeParameters) < len(call.TypeArguments) {
				continue
			}
			if callable && !method.CallSignature {
				continue
			}
			if (callable || len(call.TypeArguments) == 0) && !matchesCallableArity(syntax.ValueParameters(method.Parameters), len(call.Args)) {
				continue
			}
			signature := genericSignatureOf(method)
			signature.receiver = value
			return signature, origin
		}
		break
	}
	return genericSignature{}, nil
}

// Prefer fixed call signatures, allowing omission of trailing optional
// parameters. A rest overload may be followed by a more specific signature.
func matchesCallableArity(parameters []*syntax.Parameter, count int) bool {
	if count > len(parameters) || count > 0 && parameters[count-1].Rest {
		return false
	}
	for _, parameter := range parameters[count:] {
		if !parameter.Optional && parameter.DefaultValue == nil {
			return false
		}
	}
	return true
}

// Use the declaring class for both explicit and implicit receivers.
func classOverloads(owner *syntax.Class, first *syntax.Method) iter.Seq[*syntax.Method] {
	return func(yield func(*syntax.Method) bool) {
		if owner == nil || !owner.Declared && !owner.TypeScript {
			return
		}
		for _, sibling := range owner.Members {
			method, ok := sibling.(*syntax.Method)
			if ok && method.Name.Name == first.Name.Name && method.Static == first.Static && method.Accessor == "" {
				if !yield(method) {
					return
				}
			}
		}
	}
}

func (member typeMember) overloads() iter.Seq[syntax.Node] {
	return func(yield func(syntax.Node) bool) {
		switch first := member.method.(type) {
		case *syntax.Method:
			owner, _ := member.methodOwner.(*syntax.Class)
			for method := range classOverloads(owner, first) {
				if !yield(method) {
					return
				}
			}
		case *syntax.InterfaceMethod:
			owner, _ := member.methodOwner.(*syntax.Interface)
			if owner == nil {
				return
			}
			for _, node := range owner.Members {
				method, ok := node.(*syntax.InterfaceMethod)
				if ok && !method.Computed && method.Accessor == "" && method.Name.Name == first.Name.Name && method.CallSignature == first.CallSignature {
					if !yield(method) {
						return
					}
				}
			}
		}
	}
}

// Check arguments only for actual overload groups, after argument analysis.
func (r *Result) projectedOverload(call *syntax.Call, member typeMember, caller *scope) syntax.Node {
	if selected := discriminatedMethod(call, member); selected != nil {
		return selected
	}
	matches := func(method syntax.Node) bool {
		signature := genericSignatureOf(method)
		return r.matchesAmbientOverload(call, signature.typeParameters, signature.parameters, caller, member.scope)
	}
	var previous syntax.Node
	for method := range member.overloads() {
		if previous != nil && matches(previous) {
			return previous
		}
		previous = method
	}
	if previous != nil && previous != member.method && matches(previous) {
		return previous
	}
	return member.method
}

// A literal discriminator determines the callback's contextual parameters
// before its body is checked. A broader signature may appear first.
func discriminatedMethod(call *syntax.Call, member typeMember) syntax.Node {
	if len(call.Args) < 2 || member.methodOwner == nil {
		return nil
	}
	tag, literal := call.Args[0].(*syntax.Literal)
	if !literal {
		return nil
	}
	value := argumentLiteralName(tag, literalType(tag))
	var selected syntax.Node
	for candidate := range member.overloads() {
		signature := genericSignatureOf(candidate)
		if !matchesCallableArity(signature.parameters, len(call.Args)) || len(call.TypeArguments) > len(signature.typeParameters) ||
			typeName(signature.parameters[0].TypeAnnotation, "") != value {
			continue
		}
		if selected != nil {
			return nil
		}
		selected = candidate
	}
	return selected
}

func (binding *Binding) bindReceiverMethod(method *syntax.Method, receiver *Binding) {
	binding.Name, binding.Declaration = method.Name, method
	binding.Type = typeName(method.ReturnType, "any")
	if binding.Type == "this" && receiver != nil {
		binding.Type = receiver.Type
	}
}

// Keep the shared binding intact when adjacent calls select different
// declarations. All editor features read the selection from the callee.
func (r *Result) selectMemberOverload(call *syntax.Call, caller *scope) (*Binding, bool) {
	member, binding := r.getSelectedCallResolution(call.Callee)
	if member.methodOwner == nil {
		return nil, false
	}
	selected := r.projectedOverload(call, member, caller)
	if selected == member.method {
		return nil, false
	}
	if binding == nil {
		member.method, member.declaration = selected, selected
		r.typeMembers[call.Callee] = member
		return nil, true
	}
	resolved := *binding
	var receiver *Binding
	if binding.ImplicitReceiver() {
		receiver = caller.lookup("this")
	}
	resolved.bindReceiverMethod(selected.(*syntax.Method), receiver)
	if lambda := r.ReceiverBindings[binding]; lambda != nil {
		r.ReceiverBindings[&resolved] = lambda
	}
	r.Bindings[calleeIdentifier(call.Callee)] = &resolved
	r.Types[call.Callee] = resolved.Type
	return &resolved, true
}

// An object literal needs context before its values have been checked. Until
// overload selection, a key accepted by any viable signature is a candidate.
func (r *Result) objectArgumentContext(call *syntax.Call, index int, caller *scope, expected typeMember) typeMember {
	imported, owner := r.importedCalleeType(call.Callee, caller)
	if len(imported.AmbientSignatures) < 2 {
		return expected
	}
	var names []string
	for _, signature := range imported.AmbientSignatures {
		parameters := syntax.ValueParameters(signature.Parameters)
		if !matchesCallableArity(parameters, len(call.Args)) {
			continue
		}
		if parameter := callParameter(parameters, call.Args[index], index); parameter != nil {
			names = append(names, typeName(parameter.TypeAnnotation, "any"))
		}
	}
	if len(names) == 0 {
		return expected
	}
	return typeMember{name: strings.Join(names, " | "), scope: owner.importScope(imported)}
}

func (r *Result) selectedAmbientOverload(call *syntax.Call, caller *scope) (*syntax.Function, *scope) {
	imported, owner := r.ambientCallee(call.Callee, caller)
	if owner == nil || len(imported.AmbientSignatures) < 2 {
		return nil, nil
	}
	origin := owner.importScope(imported)
	for _, candidate := range imported.AmbientSignatures {
		if r.matchesAmbientOverload(call, candidate.TypeParameters, candidate.Parameters, caller, origin) {
			return candidate, origin
		}
	}
	return nil, nil
}

// A value annotated with typeof an imported function retains its overload set.
func (r *Result) ambientCallee(callee syntax.Node, caller *scope) (TypeImport, *scope) {
	if name, ok := callee.(*syntax.Identifier); ok {
		if binding := r.Bindings[name]; binding != nil {
			if query, yes := strings.CutPrefix(binding.member.name, "typeof "); yes {
				for s := binding.member.scope; s != nil; s = s.parent {
					if item := s.importedType(query); len(item.AmbientSignatures) > 1 {
						return item, s
					}
				}
			}
		}
	}
	return r.importedCalleeType(callee, caller)
}

func (r *Result) matchesAmbientOverload(call *syntax.Call, types []*syntax.TypeParameter, parameters []*syntax.Parameter, caller, origin *scope) bool {
	if len(types) != len(call.TypeArguments) {
		return false
	}
	if len(types) > 0 {
		origin = explicitCallTypes(types, call.TypeArguments, origin, caller)
	}
	return r.matchesArguments(parameters, call.Args, caller, origin)
}

// Choose a public constructor signature at the call site. A broader implementation
// body must not make an invalid call appear valid.
func (r *Result) selectConstructorOverload(class *syntax.Class, args []syntax.Node, explicit []*syntax.Identifier, origin, caller *scope) *syntax.Method {
	var first *syntax.Method
	for _, member := range class.Members {
		method, ok := member.(*syntax.Method)
		if !ok || method.Name.Name != "constructor" || !(class.Declared || method.MissingBody) {
			continue
		}
		if first == nil {
			first = method
			if len(class.TypeParameters) > 0 {
				types := make([]string, len(explicit))
				for i, arg := range explicit {
					types[i] = arg.Name
				}
				origin = specializeClass(class, origin, types, caller)
			}
		}
		if r.matchesArguments(method.Parameters, args, caller, origin) {
			return method
		}
	}
	// The ordinary argument checker reports why an unmatched call failed.
	return first
}

func (r *Result) matchesArguments(parameters []*syntax.Parameter, args []syntax.Node, caller, origin *scope) bool {
	for index, parameter := range parameters {
		if index >= len(args) && !parameter.Rest && !omittableParameter(parameter, origin) {
			return false
		}
	}
	for index, argument := range args {
		parameter := callParameter(parameters, argument, index)
		if parameter == nil {
			return false
		}
		if named, ok := argument.(*syntax.NamedArgument); ok {
			argument = named.Value
		}
		expected := typeName(parameter.TypeAnnotation, "any")
		if parameter.Rest {
			expected = strings.TrimSuffix(expected, "[]")
		}
		target := typeMember{name: expected, scope: origin}
		if object := objectLiteralForExpression(argument); object != nil {
			source := r.inferObjectLiteralType(object, caller, true)
			matched, checked := false, false
			for _, branch := range target.unionAlternatives(make(map[aliasReference]bool)) {
				if compatible, known := r.assignObjectLiteral(source, branch, nil); known {
					checked = true
					if compatible {
						matched = true
						break
					}
				}
			}
			if checked {
				if !matched {
					return false
				}
				continue
			}
		}
		if !r.annotatedAssignable(argument, r.Types[argument], caller, target.comparisonType()) {
			return false
		}
	}
	return true
}
