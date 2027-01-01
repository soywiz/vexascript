package analysis

import (
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type InvocationSignature struct {
	Name           string
	Parameters     []string
	TypeParameters []*syntax.TypeParameter
	ReturnType     string
	Comments       []lexer.Comment
	Selected       bool
}

func (r *Result) InvocationSignatures(call *syntax.Call) []InvocationSignature {
	if member, _ := r.getSelectedCallResolution(call.Callee); member.methodOwner != nil {
		var candidates []InvocationSignature
		for overload := range member.overloads() {
			var name string
			var comments []lexer.Comment
			switch method := overload.(type) {
			case *syntax.Method:
				name, comments = method.Name.Name, method.Comments
			case *syntax.InterfaceMethod:
				name, comments = method.Name.Name, method.Comments
			}
			signature := invocationSignature(name, genericSignatureOf(overload), member.scope, comments)
			if signature.ReturnType == "this" {
				if access, ok := call.Callee.(*syntax.Member); ok {
					signature.ReturnType, _ = typeReference(r.TextualType(access.Object))
				} else if receiver := r.lexicalScope(call.Range.Start.Offset).lookup("this"); receiver != nil {
					signature.ReturnType = receiver.Type
				}
			}
			signature.Selected = overload == member.method
			candidates = append(candidates, signature)
		}
		if len(candidates) > 1 {
			return candidates
		}
	}
	if signature := r.ReceiverInvocation(call.Callee); signature != nil {
		return []InvocationSignature{*signature}
	}
	caller := r.lexicalScope(call.Range.Start.Offset)
	if caller == nil {
		return nil
	}
	if signatures := r.importedInvocationSignatures(call.Callee, caller, false); len(signatures) > 0 {
		return signatures
	}
	signature, origin := r.callSignature(call.Callee, caller)
	var name *syntax.Identifier
	var comments []lexer.Comment
	switch callee := call.Callee.(type) {
	case *syntax.Identifier:
		name = callee
		value := r.expressionType(callee, caller).comparisonType()
		receiver, _ := splitReceiverFunctionType(value.name)
		if receiver != "" || signature.returnType == nil {
			if callable, known := callableValueSignature(value); known {
				signature, origin = callable, value.scope
				if receiver != "" && len(signature.parameters) > 0 {
					signature.parameters[0].Name = &syntax.Identifier{Name: "this"}
				}
			}
		}
	case *syntax.Member:
		name, _ = callee.Property.(*syntax.Identifier)
		resolved := r.typeMembers[callee]
		method, _ := resolved.method.(*syntax.Method)
		declaredIn := resolved.scope
		if binding := r.Bindings[name]; method == nil && binding != nil {
			method, _ = binding.Declaration.(*syntax.Method)
			declaredIn = binding.declaredIn
		}
		if method != nil {
			comments = method.Comments
			if signature.returnType == nil {
				signature, origin = genericSignatureOf(method), declaredIn
			}
		}
		if name != nil && origin == standardGlobals() && signature.returnType != nil {
			if method := primitiveMethod(r.Types[callee.Object], name.Name); method != nil && method.ReturnType == signature.returnType {
				comments = method.Comments
			}
		}
		if name != nil && signature.returnType == nil {
			receiver := primitiveBox(r.Types[callee.Object])
			if receiver == "" {
				if id, ok := callee.Object.(*syntax.Identifier); ok {
					if binding := r.Bindings[id]; binding != nil {
						receiver = binding.runtimeType
					}
				}
			}
			return runtimeInvocationSignatures(receiver, name.Name)
		}
	}
	if name == nil || signature.returnType == nil {
		return nil
	}
	return []InvocationSignature{invocationSignature(name.Name, signature, origin, comments)}
}

func (r *Result) importedInvocationSignatures(callee syntax.Node, caller *scope, hover bool) []InvocationSignature {
	item, owner := r.importedCalleeType(callee, caller)
	var signatures []InvocationSignature
	for _, declaration := range item.AmbientSignatures {
		signatures = append(signatures, invocationSignature(declaration.Name.Name, genericSignatureOf(declaration), nil, declaration.Comments))
	}
	identifier, named := callee.(*syntax.Identifier)
	function, source := item.Declaration.(*syntax.Function)
	if len(signatures) != 0 || !named || !source || item.PackageDependency {
		return signatures
	}
	binding := r.Bindings[identifier]
	origin := owner.importScope(item)
	if overloads := r.overloads[binding]; len(overloads) != 0 {
		for _, overload := range overloads {
			signatures = append(signatures, projectSignature(binding.Name.Name, overload.Function, "unknown", origin, hover))
		}
	} else {
		signatures = append(signatures, projectSignature(binding.Name.Name, function, binding.Type, origin, hover))
	}
	return signatures
}

// Project imports carry the inferred result separately from the source
// declaration. Resolve aliases in that declaration's scope, not the consumer.
func projectSignature(name string, function *syntax.Function, inferred string, origin *scope, hover bool) InvocationSignature {
	label := func(annotation *syntax.Identifier) string {
		text := typeName(annotation, "unknown")
		if resolved := origin.resolveType(text); primitiveAssignmentType(resolved) {
			return optionalTypeLabel(resolved)
		}
		return text
	}
	result := InvocationSignature{Name: name, TypeParameters: function.TypeParameters, Comments: function.Comments, ReturnType: inferred}
	if function.ReturnType != nil {
		result.ReturnType = callableResult(label(function.ReturnType), function.Async || function.Sync, function.Generator)
	}
	for _, parameter := range syntax.ValueParameters(function.Parameters) {
		key, value := strings.TrimSuffix(parameterLabel(parameter), "?"), label(parameter.TypeAnnotation)
		if hover {
			if bare, optional := strings.CutSuffix(value, "?"); optional {
				value = bare + " | undefined"
			}
		}
		result.Parameters = append(result.Parameters, key+": "+value)
	}
	return result
}

// ImportedFunctionSignatures returns the signatures visible at a named import or use.
func (r *Result) ImportedFunctionSignatures(identifier *syntax.Identifier) []InvocationSignature {
	if origin := r.lexicalScope(identifier.Range.Start.Offset); origin != nil {
		return r.importedInvocationSignatures(identifier, origin, true)
	}
	return nil
}

// RuntimeConstructorSignature returns the declaration used for a standard constructor.
func (r *Result) RuntimeConstructorSignature(callee syntax.Node) *InvocationSignature {
	name, ok := callee.(*syntax.Identifier)
	if !ok {
		return nil
	}
	if binding := r.Bindings[name]; binding != nil && binding.constructor != nil {
		declaration := binding.constructor
		signature := invocationSignature(name.Name, genericSignatureOf(declaration), nil, declaration.Comments)
		return &signature
	}
	return nil
}

// RuntimeConstructorDeclaration finds the standard constructor selected by arity.
func (r *Result) RuntimeConstructorDeclaration(
	callee syntax.Node,
	argumentCount int,
) (InvocationSignature, RuntimeDeclarationLocation, bool) {
	identifier, ok := callee.(*syntax.Identifier)
	if !ok {
		return InvocationSignature{}, RuntimeDeclarationLocation{}, false
	}
	binding := r.Bindings[identifier]
	if binding == nil || binding.Kind != "class" || binding.runtimeType == "" {
		return InvocationSignature{}, RuntimeDeclarationLocation{}, false
	}
	for _, declaration := range runtimeInterfaceDeclarations(binding.runtimeType) {
		for _, node := range declaration.Members {
			method, ok := node.(*syntax.InterfaceMethod)
			if !ok || method.Name.Name != "new" {
				continue
			}
			required, variadic := 0, false
			for _, parameter := range method.Parameters {
				if parameter.Rest {
					variadic = true
				} else if !parameter.Optional && parameter.DefaultValue == nil {
					required++
				}
			}
			if argumentCount < required || !variadic && argumentCount > len(method.Parameters) {
				continue
			}
			if span, known := runtimeDeclarationLocations.Load(method.Name); known {
				return invocationSignature(identifier.Name, genericSignatureOf(method), nil, method.Comments),
					span.(RuntimeDeclarationLocation), true
			}
		}
	}
	return InvocationSignature{}, RuntimeDeclarationLocation{}, false
}

func parameterLabel(parameter *syntax.Parameter) string {
	name := bindingNameText(parameter.Name)
	if parameter.Rest {
		return "..." + name
	}
	if parameter.Optional || parameter.DefaultValue != nil {
		return name + "?"
	}
	return name
}

func invocationSignature(name string, signature genericSignature, origin *scope, comments []lexer.Comment) InvocationSignature {
	result := InvocationSignature{Name: name, Comments: comments}
	for _, parameter := range signature.parameters {
		label := parameterLabel(parameter)
		annotation := typeName(parameter.TypeAnnotation, "unknown")
		if origin != nil {
			// Substitute type parameters without expanding declaration aliases.
			annotation = origin.substituteArguments(annotation, make(map[aliasReference]bool))
		}
		result.Parameters = append(result.Parameters, label+": "+annotation)
	}
	result.ReturnType = typeName(signature.returnType, "")
	if result.ReturnType != "" && origin != nil {
		result.ReturnType = origin.resolveType(result.ReturnType)
	}
	return result
}

func runtimeInvocationSignatures(receiver, method string) []InvocationSignature {
	if receiver == "" {
		return nil
	}
	var signatures []InvocationSignature
	for _, declaration := range runtimeInterfaceDeclarations(receiver) {
		for _, node := range declaration.Members {
			if candidate, ok := node.(*syntax.InterfaceMethod); ok && candidate.Name.Name == method {
				signatures = append(signatures, invocationSignature(method, genericSignatureOf(candidate), nil, candidate.Comments))
			}
		}
	}
	return signatures
}

// ImplicitCallableSignature uses the projected type of a function-valued
// receiver property. A nullable union must keep its non-callable branches.
func (b Binding) ImplicitCallableSignature() *InvocationSignature {
	if !b.ImplicitReceiver() || b.Name == nil || b.member.scope == nil {
		return nil
	}
	if _, _, callable := functionTypeParts(b.member.name); !callable {
		return nil
	}
	callable, ok := callableValueSignature(b.member)
	if !ok {
		return nil
	}
	signature := invocationSignature(b.Name.Name, callable, b.member.scope, nil)
	return &signature
}

// ReceiverInvocation uses the bound declaration and its specialized return
// type for bare receiver methods and explicit extension calls.
func (r *Result) ReceiverInvocation(callee syntax.Node) *InvocationSignature {
	var declaration syntax.Node
	var origin *scope
	var name, result string
	switch node := callee.(type) {
	case *syntax.Identifier:
		binding := r.Bindings[node]
		if binding == nil || !binding.ImplicitReceiver() {
			return nil
		}
		if signature := binding.ImplicitCallableSignature(); signature != nil {
			return signature
		}
		declaration, origin, name, result = binding.Declaration, binding.declaredIn, node.Name, binding.Type
	case *syntax.Member:
		extension, found := r.extensionMembers[node]
		if !found {
			return nil
		}
		declaration, origin, name, result = extension.Declaration, extension.scope, extension.Name, extension.Type
	default:
		return nil
	}
	var comments []lexer.Comment
	switch method := declaration.(type) {
	case *syntax.Function:
		comments = method.Comments
	case *syntax.Method:
		if method.Accessor != "" {
			return nil
		}
		comments = method.Comments
	case *syntax.InterfaceMethod:
		if method.Accessor != "" {
			return nil
		}
		comments = method.Comments
	default:
		return nil
	}
	signature := invocationSignature(name, genericSignatureOf(declaration), origin, comments)
	if signature.ReturnType == "this" || signature.ReturnType == "" {
		signature.ReturnType = result
	}
	return &signature
}

// ResolvedMemberInvocation reports the signature of a resolved member, using
// the call's instantiated type arguments when available.
func (r *Result) ResolvedMemberInvocation(member *syntax.Member) *InvocationSignature {
	resolved := r.typeMembers[member]
	var name string
	var comments []lexer.Comment
	switch method := resolved.method.(type) {
	case *syntax.InterfaceMethod:
		name, comments = method.Name.Name, method.Comments
	case *syntax.Method:
		name, comments = method.Name.Name, method.Comments
	default:
		return nil
	}
	origin := resolved.scope
	for _, call := range r.Calls {
		if call.Callee == member && r.typeMembers[call].scope != nil {
			origin = r.typeMembers[call].scope
			break
		}
	}
	if origin == nil {
		return nil
	}
	signature := invocationSignature(name, genericSignatureOf(resolved.method), origin, comments)
	if signature.ReturnType == "this" {
		signature.ReturnType, _ = typeReference(r.TextualType(member.Object))
	}
	return &signature
}

// RuntimeMemberInvocation returns the first declared signature of a runtime member.
func (r *Result) RuntimeMemberInvocation(member *syntax.Member) *InvocationSignature {
	name, ok := member.Property.(*syntax.Identifier)
	if !ok || member.Computed {
		return nil
	}
	receiver, _ := r.runtimeReceiver(member.Object)
	signatures := runtimeInvocationSignatures(receiver, name.Name)
	if len(signatures) == 0 {
		return nil
	}
	return &signatures[0]
}

// InlayParameters uses declared names even when the imported function
// has no explicit return type and therefore no checked call signature.
func (r *Result) InlayParameters(node syntax.Node) []string {
	var callee syntax.Node
	var args []syntax.Node
	switch n := node.(type) {
	case *syntax.Call:
		callee, args = n.Callee, n.Args
		if binding := r.Bindings[calleeIdentifier(callee)]; binding != nil && len(r.ImportedOverloads[binding.Name]) != 0 {
			return nil
		}
	case *syntax.New:
		callee, args = n.Callee, n.Args
	default:
		return nil
	}
	if selected := r.selectedConstructors[callee]; selected != nil {
		return declaredParameterNames(syntax.ValueParameters(selected.Parameters))
	}
	if names := r.ParameterNames(callee); names != nil {
		return names
	}
	caller := r.lexicalScope(node.Location().Start.Offset)
	if caller == nil {
		return nil
	}
	if call, ok := node.(*syntax.New); ok {
		return r.constructorHintParameters(call)
	}
	call := node.(*syntax.Call)
	// Structural built-ins have synthetic parameter names for displaying a
	// signature. They have no source declaration to supply argument hints.
	if member, ok := call.Callee.(*syntax.Member); ok {
		if receiver := r.typeMembers[member.Object]; receiver.shape != nil && receiver.scope == standardGlobals() {
			return nil
		}
	}
	signature, _ := r.invocationSignatureForCall(call, caller)
	if from, known := r.arrayFromSignature(call); known {
		signature = from
		if len(call.Args) == 1 {
			for _, declaration := range runtimeInterfaceDeclarations("ArrayConstructor") {
				for _, entry := range declaration.Members {
					if method, ok := entry.(*syntax.InterfaceMethod); ok && method.Name.Name == "from" && len(method.Parameters) == 1 {
						return declaredParameterNames(method.Parameters)
					}
				}
			}
		}
	}
	if member, ok := callee.(*syntax.Member); ok && !member.Computed {
		if name, ok := member.Property.(*syntax.Identifier); ok && len(signature.parameters) < len(args) {
			if methods := r.runtimeGlobalOverloads(member.Object, name.Name); len(methods) > 0 {
				for _, method := range methods {
					if r.matchesArguments(method.Parameters, args, caller, standardGlobals()) {
						return declaredParameterNames(method.Parameters)
					}
				}
				return declaredParameterNames(signature.parameters)
			}
			receiver := r.expressionType(member.Object, caller)
			if receiver.scope != nil && !receiver.shadowsRuntimeInterface() {
				branches := receiver.unionAlternatives(make(map[aliasReference]bool))
				if len(branches) > 1 {
					var names []string
					for i, branch := range branches {
						item, ok := branch.at(strconv.Quote(name.Name), make(map[aliasReference]bool))
						if !ok || item.method == nil {
							return nil
						}
						candidate := declaredParameterNames(genericSignatureOf(item.method).parameters)
						if i != 0 && !slices.Equal(names, candidate) {
							return nil
						}
						names = candidate
					}
					return names
				}
			}
			runtimeName, _ := r.runtimeReceiver(member.Object)
			if runtimeName != "" && len(runtimeInterfaceDeclarations(runtimeName)) == 0 {
				runtimeName, _ = typeReference(r.Types[member.Object])
			}
			for _, decl := range runtimeInterfaceDeclarations(runtimeName) {
				for _, entry := range decl.Members {
					if m, ok := entry.(*syntax.InterfaceMethod); ok && m.Name.Name == name.Name && len(m.Parameters) >= len(args) {
						return declaredParameterNames(m.Parameters)
					}
				}
			}
		}
	}
	return declaredParameterNames(signature.parameters)
}

func (r *Result) constructorHintParameters(call *syntax.New) []string {
	name, ok := call.Callee.(*syntax.Identifier)
	if !ok || len(call.Args) == 0 {
		return nil
	}
	binding := r.Bindings[name]
	if binding == nil || binding != standardGlobals().names[name.Name] {
		return nil
	}
	var parameters []*syntax.Parameter
	for _, declaration := range runtimeInterfaceDeclarations(binding.runtimeType) {
		for _, entry := range declaration.Members {
			if method, ok := entry.(*syntax.InterfaceMethod); ok && method.Name.Name == "new" && len(method.Parameters) >= len(call.Args) {
				parameters = method.Parameters
			}
		}
	}
	return declaredParameterNames(parameters)
}

// InlayValueType uses the checked type and preserves explicit type arguments and awaited aliases.
func (r *Result) InlayValueType(node syntax.Node) string {
	resolved := r.Types[node]
	if _, ok := node.(*syntax.Object); ok {
		if m := r.typeMembers[node]; m.shape != nil {
			return m.resolvedName(make(map[aliasReference]bool))
		}
	}
	// When no call was resolved, the fallback type can still be the
	// callee itself. It is not a return type, even inside an await.
	value := node
	if unary, ok := node.(*syntax.Unary); ok && unary.Operator == "await" {
		value = unary.Argument
	}
	if call, ok := value.(*syntax.Call); ok && r.typeMembers[call].scope == nil && r.Types[call] == r.Types[call.Callee] {
		if _, _, _, _, conditional := conditionalParts(resolved); conditional || resolved == "function" || topLevelTypeIndex(resolved, " => ") >= 0 {
			return ""
		}
	}
	member := r.typeMembers[node]
	if expression, ok := node.(*syntax.New); ok && len(expression.TypeArguments) > 0 {
		if id, ok := expression.Callee.(*syntax.Identifier); ok {
			if base, _ := typeReference(resolved); base == id.Name {
				arguments := make([]string, len(expression.TypeArguments))
				for i, t := range expression.TypeArguments {
					arguments[i] = t.Name
				}
				return base + "<" + strings.Join(arguments, ", ") + ">"
			}
		}
	}
	if !r.AutoAwaited[node] {
		if member.scope != nil && strings.Contains(member.name, "<") && (strings.HasPrefix(resolved, "{ readonly [") || len(resolved) > 80 && !strings.HasPrefix(resolved, "{")) {
			if base, _ := typeReference(member.name); typeIdentifier(base) {
				return member.renderBoundName(make(map[typeMember]string), 0)
			}
		}
		return optionalTypeLabel(resolved)
	}
	if typeIdentifier(member.name) {
		for owner := member.scope; owner != nil; owner = owner.parent {
			if _, known := owner.aliasAt(member.name); known {
				return member.name
			}
		}
	}
	return resolved
}

// CompactInlayType limits large type expansions to a short inline preview.
// The full type stays available in hover.
func CompactInlayType(name string) string {
	if len(name) <= 60 {
		return name
	}
	length := len(utf16.Encode([]rune(name)))
	if length <= 60 {
		return name
	}
	if alternatives := splitTypeList(name, '|'); len(alternatives) > 4 {
		return strings.Join(alternatives[:4], " | ") + " | …"
	}
	if length <= 80 {
		return name
	}
	if base, args := typeReference(name); len(args) > 0 && typeIdentifier(base) {
		return base + "<…>"
	}
	if fields, ok := objectShape(name, nil); ok {
		var labels []string
		for _, field := range fields.fields[:min(3, len(fields.fields))] {
			labels = append(labels, field.name)
		}
		if len(fields.fields) > 3 {
			labels = append(labels, "…")
		}
		return "{ " + strings.Join(labels, ", ") + " }"
	}
	return name
}
