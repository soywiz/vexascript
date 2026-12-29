package analysis

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type genericSignature struct {
	parameters     []*syntax.Parameter
	typeParameters []*syntax.TypeParameter
	returnType     *syntax.Identifier
	async          bool
	generator      bool
	receiver       typeMember
}

func genericSignatureOf(node syntax.Node) genericSignature {
	signature := declaredSignatureOf(node)
	signature.parameters = syntax.ValueParameters(signature.parameters)
	return signature
}

// Completion details display the source signature, including a type-only receiver.
func declaredSignatureOf(node syntax.Node) genericSignature {
	switch declaration := node.(type) {
	case *syntax.Function:
		return genericSignature{parameters: declaration.Parameters, typeParameters: declaration.TypeParameters, returnType: declaration.ReturnType, async: declaration.Async || declaration.Sync, generator: declaration.Generator}
	case *syntax.Method:
		return genericSignature{parameters: declaration.Parameters, typeParameters: declaration.TypeParameters, returnType: declaration.ReturnType, async: declaration.Async || declaration.Sync, generator: declaration.Generator}
	case *syntax.InterfaceMethod:
		return genericSignature{parameters: declaration.Parameters, typeParameters: declaration.TypeParameters, returnType: declaration.ReturnType}
	case *syntax.Arrow:
		return genericSignature{parameters: declaration.Parameters, typeParameters: declaration.TypeParameters, returnType: declaration.ReturnType, async: declaration.Async || declaration.Sync}
	case *syntax.FunctionValue:
		return genericSignature{parameters: declaration.Parameters, typeParameters: declaration.TypeParameters, returnType: declaration.ReturnType, async: declaration.Async || declaration.Sync, generator: declaration.Generator}
	}
	return genericSignature{}
}

func (r *Result) typedCallResult(call *syntax.Call, signature genericSignature, origin, caller *scope, expected typeMember) (string, bool) {
	if signature.returnType == nil {
		return "", false
	}
	if signature.receiver.scope != nil {
		origin = origin.child()
		origin.arguments = map[string]typeMember{"this": signature.receiver}
	}
	arguments := make(map[string]typeMember, len(signature.typeParameters))
	seen := make(map[aliasReference]bool)
	for i, parameter := range signature.typeParameters {
		var argument typeMember
		if i < len(call.TypeArguments) {
			argument = caller.scopedArgument(call.TypeArguments[i].Name, seen)
		}
		arguments[parameter.Name.Name] = argument
	}
	indexedReceiver, projected := indexedType(signature.returnType.Name)
	_, standardArrayCall := r.arrayFromSignature(call)
	if standardArrayCall {
		r.arrayFromArguments(call, signature, caller, arguments)
	}
	// A generic callback can precede the value that determines its input type.
	// Infer ordinary arguments first, then specialize those callbacks.
	type pendingCallback struct {
		pattern   string
		signature genericSignature
		value     typeMember
	}
	var callbacks []pendingCallback
	var callbackOutputs []string
	for i, arg := range call.Args {
		parameter := callParameter(signature.parameters, arg, i)
		if parameter != nil && parameter.TypeAnnotation != nil {
			expected := parameter.TypeAnnotation.Name
			if parameter.Rest {
				expected = strings.TrimSuffix(expected, "[]")
			}
			actual := r.callInferenceType(arg, expected, signature.typeParameters, caller)
			// Passing a class to a construct signature infers the instance
			// type from the result of new, including through a factory alias.
			if id, ok := arg.(*syntax.Identifier); ok && len(arguments) > 0 {
				if binding := r.Bindings[id]; binding != nil && binding.Kind == "class" {
					constructor := strings.TrimPrefix(origin.resolveType(expected), "abstract ")
					if body, ok := strings.CutPrefix(constructor, "new "); ok {
						if _, instance, valid := functionTypeParts(body); valid {
							inferCallArgument(instance, typeMember{name: id.Name, scope: caller}, arguments)
							continue
						}
					}
				}
			}
			// Contextual placeholders in a callback signature can hide
			// the concrete value computed by an expression-bodied lambda.
			if arrow, ok := arg.(*syntax.Arrow); ok && arrow.ReturnType == nil && !arrow.Async && !arrow.Sync {
				if _, output, ok := functionTypeParts(expected); ok {
					if signature.receiver.scope != nil && len(arguments) > 0 && strings.Contains(signature.returnType.Name, "<") {
						callbackOutputs = append(callbackOutputs, splitTypeList(output, '|')...)
					}
					if name := r.Types[arrow.Body]; name != "" && name != "unknown" && name != "any" && strings.Contains(output, "<") {
						inferCallArgument(output, typeMember{name: name, scope: caller}, arguments)
					}
				}
			}
			callback := genericSignatureOf(arg)
			if receiver, _, ok := functionTypeParts(expected); ok && callback.returnType == nil && strings.HasPrefix(actual.name, "<") {
				callback, _ = genericValueSignature(actual.name, len(receiver))
			}
			if len(callback.typeParameters) > 0 {
				callbacks = append(callbacks, pendingCallback{expected, callback, actual})
				continue
			}
			if len(projected) > 0 && indexedReceiver == expected && !strings.HasPrefix(actual.name, "readonly [") {
				for _, typeParameter := range signature.typeParameters {
					if typeParameter.Name.Name == expected && typeParameter.Constraint != nil {
						actual = r.constrainedArrayArgument(arg, typeParameter.Constraint.Name, actual, origin, caller)
						break
					}
				}
			}
			inferCallParameter(expected, actual, arguments, origin)
		}
	}
	for _, callback := range callbacks {
		if !inferGenericCallback(callback.pattern, callback.signature, callback.value, arguments, origin) {
			inferCallParameter(callback.pattern, callback.value, arguments, origin)
		}
	}
	if len(arguments) > 0 && expected.scope != nil {
		inferCallArgument(signature.returnType.Name, expected.comparisonType(), arguments)
	}
	for _, parameter := range signature.typeParameters {
		name := parameter.Name.Name
		argument := arguments[name]
		if argument.name == "" {
			fallback := parameter.DefaultType
			if fallback == nil && parameter.Constraint != nil && (len(call.Args) == 0 || primitiveBox(parameter.Constraint.Name) != "") {
				fallback = parameter.Constraint
			}
			// Preserve the outer result of a higher-order call when only
			// the result of its callback remains unknown.
			if fallback == nil && parameter.Constraint == nil && (slices.Contains(callbackOutputs, name) || strings.HasPrefix(signature.returnType.Name, "<")) {
				fallback = &syntax.Identifier{Name: "unknown"}
			}
			if fallback == nil {
				return "", false
			}
			argument = origin.scopedArgument(fallback.Name, seen)
		}
		origin = origin.child()
		origin.arguments = map[string]typeMember{name: argument}
	}
	target := signature.returnType.Name
	if predicateResult(target) != "" {
		target = "boolean"
	}
	// Fill omitted interface defaults before a later call tries to infer
	// arguments from this result, including a returned generic callback.
	if base, params := typeReference(target); len(params) > 0 && typeIdentifier(base) {
		alias := (typeMember{name: target, scope: origin}).declarationAlias()
		if alias.object != nil && len(params) < len(alias.parameters) {
			if bound, ok := alias.specialize(origin, params, seen); ok {
				for _, parameter := range alias.parameters[len(params):] {
					argument, _ := bound.typeParameter(parameter.Name.Name)
					params = append(params, argument.resolvedName(seen))
				}
				target = base + "<" + strings.Join(params, ", ") + ">"
			}
		}
	}
	result := origin.resolveType(target)
	if signature.generator || signature.async && awaitedType(result) == result {
		target = callableResult(target, signature.async, signature.generator)
		result = callableResult(result, signature.async, signature.generator)
	}
	r.typeMembers[call] = typeMember{name: target, scope: origin}
	return result, true
}

// Match generic inference in callback inputs and returned values. A direct
// primitive constraint preserves literal arguments. Const parameters also
// retain tuples for nested queries such as Box<T[number]>.
func (r *Result) callInferenceType(argument syntax.Node, expected string, parameters []*syntax.TypeParameter, caller *scope) typeMember {
	if named, ok := argument.(*syntax.NamedArgument); ok {
		argument = named.Value
	}
	for _, parameter := range parameters {
		if parameter.Name.Name != expected {
			continue
		}
		constraint := typeName(parameter.Constraint, "")
		switch value := argument.(type) {
		case *syntax.Array:
			if _, readonly, homogeneous := arrayType(constraint); parameter.Const && (!homogeneous || readonly) && !strings.HasPrefix(constraint, "Array<") {
				return r.inferConstType(argument, caller)
			}
		case *syntax.Literal:
			// Keep a constrained string key until dependent return types have
			// selected their branch, including constraints expressed via an alias.
			stringKey := value.Kind == syntax.StringLiteral && constraint != ""
			if parameter.Const || stringKey || constraint == "string" || constraint == "number" || constraint == "boolean" {
				return r.inferConstType(argument, caller)
			}
		}
		break
	}
	return r.inferenceType(argument, caller)
}

func (r *Result) constrainedArrayArgument(argument syntax.Node, constraint string, fallback typeMember, origin, caller *scope) typeMember {
	if named, ok := argument.(*syntax.NamedArgument); ok {
		argument = named.Value
	}
	array, literal := argument.(*syntax.Array)
	if !literal {
		return fallback
	}
	resolved := origin.resolveType(constraint)
	_, readonly, homogeneous := arrayType(resolved)
	_, tuple := tupleElements(resolved)
	if !tuple && (!homogeneous || !readonly) {
		return fallback
	}
	elements := make([]string, len(array.Elements))
	for i, element := range array.Elements {
		if _, spread := element.(*syntax.Spread); spread {
			return fallback
		}
		value := r.inferenceType(element, caller).name
		if value == "" {
			value = "any"
		}
		elements[i] = value
	}
	return typeMember{name: "[" + strings.Join(elements, ", ") + "]", scope: caller}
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

// Infer a callback's own type parameters from the caller's contextual inputs.
// Never let the callback's local T become a substitution for the caller's T.
func inferGenericCallback(pattern string, signature genericSignature, value typeMember, arguments map[string]typeMember, origin *scope) bool {
	inputs, output, ok := functionTypeParts(pattern)
	if !ok {
		return false
	}
	_, result, _ := functionTypeParts(value.name)
	result = typeName(signature.returnType, result)
	if result == "" {
		return false
	}
	contextual := origin.child()
	contextual.arguments = arguments
	local := value.scope.child()
	local.arguments = make(map[string]typeMember, len(signature.typeParameters))
	for _, parameter := range signature.typeParameters {
		local.arguments[parameter.Name.Name] = typeMember{}
	}
	for i, parameter := range signature.parameters {
		if i >= len(inputs) || parameter.TypeAnnotation == nil {
			break
		}
		input := contextualParameterType(inputs[i])
		if arg, pending := arguments[input]; pending && arg.name == "" {
			continue
		}
		inferCallArgument(parameter.TypeAnnotation.Name, typeMember{name: contextual.resolveType(input), scope: origin}, local.arguments)
	}
	for _, inferred := range local.arguments {
		if inferred.name == "" {
			return true
		}
	}
	inferCallArgument(output, typeMember{name: local.resolveType(result), scope: value.scope}, arguments)
	return true
}

func inferCallParameter(pattern string, value typeMember, arguments map[string]typeMember, origin *scope) {
	inferCallArgument(pattern, value, arguments)
	if value.shape == nil {
		return
	}
	formal := typeMember{name: pattern, scope: origin}
	fields, known := formal.record(make(map[aliasReference]bool))
	if !known {
		return
	}
	for _, field := range fields.fields {
		actual, found := value.shape.field(field.name)
		if !found {
			continue
		}
		supplied, callable := callableValueSignature(actual.member)
		if !callable || supplied.returnType.Name == "unknown" || supplied.returnType.Name == "any" {
			continue
		}
		required := genericSignatureOf(field.member.method)
		if required.returnType == nil {
			required, _ = callableValueSignature(field.member)
		}
		if required.returnType != nil {
			expected := field.member.scope.resolveType(required.returnType.Name)
			actual := typeMember{name: supplied.returnType.Name, scope: actual.member.scope}
			inferCallArgument(expected, actual, arguments)
		}
	}
}

func inferCallArgument(pattern string, value typeMember, arguments map[string]typeMember) {
	pattern = unparenthesizedType(pattern)
	if prior, parameter := arguments[pattern]; parameter {
		if prior.name == "" {
			arguments[pattern] = value
		}
		return
	}
	if expected := predicateResult(pattern); expected != "" {
		if actual := predicateResult(value.name); actual != "" {
			inferCallArgument(expected, typeMember{name: actual, scope: value.scope}, arguments)
		}
		return
	}
	if _, expected, callable := functionTypeParts(pattern); callable {
		if _, actual, known := functionTypeParts(value.name); known && actual != "any" && actual != "unknown" {
			inferCallArgument(expected, typeMember{name: actual, scope: value.scope}, arguments)
		}
		return
	}
	if alternatives := splitTypeList(pattern, '|'); len(alternatives) > 1 {
		// Infer from structured alternatives before considering a bare parameter.
		// Promise<T> | T should infer T from the fulfillment type of a promise.
		for _, alternative := range alternatives {
			if _, parameter := arguments[unparenthesizedType(alternative)]; !parameter {
				inferCallArgument(alternative, value, arguments)
			}
		}
		for _, alternative := range alternatives {
			if _, parameter := arguments[unparenthesizedType(alternative)]; parameter {
				inferCallArgument(alternative, value, arguments)
			}
		}
		return
	}
	if parts := splitTypeList(pattern, '&'); len(parts) > 1 {
		for _, part := range parts {
			inferCallArgument(part, value, arguments)
		}
		return
	}
	if element, _, array := arrayType(pattern); array {
		if actual, _, array := arrayType(value.name); array {
			inferCallArgument(element, typeMember{name: actual, scope: value.scope}, arguments)
		}
		return
	}
	base, nested, generic := strings.Cut(pattern, "<")
	if generic && (base == "ReadonlyArray" || base == "Array") {
		if element, array := inferenceArrayElement(value.name, base == "ReadonlyArray"); array {
			inferCallArgument(strings.TrimSuffix(nested, ">"), typeMember{name: element, scope: value.scope}, arguments)
			return
		}
	}
	if generic && value.scope != nil {
		if argument, ok := value.scope.typeParameter(value.name); ok {
			value = argument
		}
	}
	actualBase, actual, actualGeneric := strings.Cut(value.name, "<")
	if generic && actualGeneric && (base == actualBase || readonlyCollectionMatches(base, actualBase, value.scope)) && strings.HasSuffix(nested, ">") && strings.HasSuffix(actual, ">") {
		expected := splitTypeList(strings.TrimSuffix(nested, ">"), ',')
		provided := splitTypeList(strings.TrimSuffix(actual, ">"), ',')
		for i := 0; i < min(len(expected), len(provided)); i++ {
			inferCallArgument(expected[i], typeMember{name: provided[i], scope: value.scope}, arguments)
		}
	}
}

func inferenceArrayElement(name string, acceptsReadOnly bool) (string, bool) {
	var elements []string
	for _, part := range splitTypeList(name, '|') {
		part = unparenthesizedType(part)
		if element, readOnly, array := arrayType(part); array && (acceptsReadOnly || !readOnly) {
			elements = append(elements, element)
		} else if tuple, known := tupleElements(part); known && (acceptsReadOnly || !strings.HasPrefix(part, "readonly ")) {
			elements = append(elements, tuple...)
		} else {
			return "", false
		}
	}
	if len(elements) == 0 {
		return "never", true
	}
	return joinedTypeUnion(elements), true
}

func readonlyCollectionMatches(expected, actual string, origin *scope) bool {
	if (actual == "Set" || actual == "Map") && expected == "Readonly"+actual {
		declared, _ := origin.classType(actual)
		return declared == nil
	}
	return false
}

func expectedArrayElement(expected typeMember, index int) typeMember {
	if expected.scope == nil {
		return typeMember{}
	}
	element, _, array := arrayType(expected.name)
	if array {
		return typeMember{name: element, scope: expected.scope}
	}
	if elements, tuple := tupleElements(expected.name); tuple && index < len(elements) {
		return typeMember{name: elements[index], scope: expected.scope}
	}
	return typeMember{}
}

func computedObjectKey(key syntax.Node, caller *scope) string {
	if comma, ok := key.(*syntax.Comma); ok && len(comma.Expressions) > 0 {
		return computedObjectKey(comma.Expressions[len(comma.Expressions)-1], caller)
	}
	if id, ok := key.(*syntax.Identifier); ok {
		binding := caller.lookup(id.Name)
		if binding == nil {
			return ""
		}
		decl, ok := binding.Declaration.(*syntax.Variable)
		if !ok || decl.Name != binding.Name || (decl.DeclarationKind != "const" && decl.DeclarationKind != "val") {
			return ""
		}
		key = decl.Initializer
	}
	if assertion, ok := key.(*syntax.Assertion); ok && typeName(assertion.TypeAnnotation, "") == "const" {
		key = assertion.Expression
	}
	if number, ok := numberLiteralValue(key); ok {
		return strconv.FormatFloat(number, 'f', -1, 64)
	}
	if literal, ok := key.(*syntax.Literal); ok {
		return objectPropertyName(literal)
	}
	return ""
}

func objectPropertyName(key syntax.Node) string {
	switch name := key.(type) {
	case *syntax.Identifier:
		return name.Name
	case *syntax.Literal:
		if text, ok := name.Value.(lexer.Text); ok {
			quoted, _ := text.MarshalJSON()
			return string(quoted)
		}
	}
	return ""
}

func (r *Result) inferenceType(argument syntax.Node, caller *scope) typeMember {
	switch argument := argument.(type) {
	case *syntax.NamedArgument:
		return r.inferenceType(argument.Value, caller)
	case *syntax.Object:
		return r.inferObjectType(argument, caller, false)
	case *syntax.Identifier:
		if binding := r.Bindings[argument]; binding != nil {
			signature := genericSignatureOf(binding.Declaration)
			if signature.returnType != nil && predicateResult(signature.returnType.Name) != "" {
				origin := binding.declaredIn
				if origin == nil {
					origin = caller
				}
				contract := contractMember{method: true, parameters: signature.parameters,
					typeRef: typeMember{name: signature.returnType.Name, scope: origin}}
				return typeMember{name: contract.label(), scope: origin}
			}
		}
	}
	if member := r.expressionType(argument, caller); member.scope != nil {
		return member
	}
	return typeMember{name: r.Types[argument], scope: caller}
}

func (r *Result) inferObjectType(argument *syntax.Object, caller *scope, preserveLiterals bool) typeMember {
	if inferred := r.typeMembers[argument]; !preserveLiterals && inferred.scope != nil {
		return inferred
	}
	fields := make([]typeField, 0, len(argument.Properties))
	for _, property := range argument.Properties {
		if spread, ok := property.(*syntax.ObjectSpread); ok {
			member := r.inferenceType(spread.Argument, caller)
			if len(argument.Properties) == 1 {
				if record, known := recordTypeOf(member.comparisonType()); known && record.open {
					return member
				}
			}
			if shape := member.spreadShape(); shape != nil {
				fields = append(fields, shape.fields...)
				continue
			}
		}
		field, ok := property.(*syntax.ObjectEntry)
		if !ok {
			return r.expressionType(argument, caller)
		}
		key := objectPropertyName(field.Key)
		if field.Computed {
			key = computedObjectKey(field.Key, caller)
		}
		if key == "" {
			return r.expressionType(argument, caller)
		}
		member := r.inferenceType(field.Value, caller)
		if preserveLiterals {
			member = r.inferConstType(field.Value, caller)
		}
		if member.name == "" {
			member = typeMember{name: "any", scope: caller}
		}
		if function, ok := field.Value.(*syntax.FunctionValue); field.Method && ok {
			member.method = function
			contract := fieldContractMember(typeField{member: member})
			if function.ReturnType == nil {
				contract.typeRef.name = r.inferredContractReturn(function.Body)
			}
			switch field.Accessor {
			case "get":
				member = contract.typeRef
			case "set":
				if _, exists := (&typeShape{fields: fields}).field(key); exists {
					continue
				}
				member = typeMember{name: "unknown", scope: caller}
				if values := syntax.ValueParameters(function.Parameters); len(values) == 1 {
					member.name = typeName(values[0].TypeAnnotation, "unknown")
				}
			default:
				member.name = contract.label()
			}
		}
		fields = append(fields, typeField{name: key, member: member, readonly: preserveLiterals})
	}
	return typeMember{name: "object", scope: caller, shape: &typeShape{fields: fields}}
}

func (member typeMember) spreadFields() (*typeShape, bool) {
	if fields, known := member.record(make(map[aliasReference]bool)); known {
		return fields, true
	}
	member = member.comparisonType()
	class, owner := member.scope.classType(member.name)
	return classFieldAssignmentShape(class, owner, nil)
}

// A spread member is optional when one of the source alternatives has no such key.
func (member typeMember) spreadShape() *typeShape {
	if shape, known := member.spreadFields(); known {
		return shape
	}
	alternatives := member.comparisonType().unionAlternatives(make(map[aliasReference]bool))
	if len(alternatives) < 2 {
		return nil
	}
	shapes := make([]*typeShape, len(alternatives))
	keys := make(map[string]bool)
	var names []string
	for index, option := range alternatives {
		shape, _ := option.spreadFields()
		shapes[index] = shape
		if shape == nil {
			continue
		}
		for _, field := range shape.fields {
			name := propertyKey(field.name)
			if !keys[name] {
				names = append(names, name)
				keys[name] = true
			}
		}
	}
	merged := &typeShape{}
	for _, name := range names {
		var parts []string
		optional := false
		for _, shape := range shapes {
			if shape == nil {
				optional = true
				continue
			}
			field, present := shape.field(strconv.Quote(name))
			optional = optional || !present || field.optional
			if present {
				parts = append(parts, field.member.resolvedName(make(map[aliasReference]bool)))
			}
		}
		merged.fields = append(merged.fields, typeField{
			name: name, optional: optional, member: typeMember{name: joinedTypeUnion(parts), scope: member.scope},
		})
	}
	return merged
}

func (r *Result) inferConstType(expression syntax.Node, caller *scope) typeMember {
	switch node := expression.(type) {
	case *syntax.Object:
		return r.inferObjectType(node, caller, true)
	case *syntax.Array:
		parts := make([]string, 0, len(node.Elements))
		for _, element := range node.Elements {
			if spread, ok := element.(*syntax.Spread); ok {
				source := r.inferenceType(spread.Argument, caller).resolvedName(make(map[aliasReference]bool))
				if items, tuple := tupleElements(source); tuple {
					parts = append(parts, items...)
					continue
				}
				parts = append(parts, "..."+arrayTypeName(r.arraySpreadElement(spread, caller), false))
				continue
			}
			parts = append(parts, r.inferConstType(element, caller).resolvedName(make(map[aliasReference]bool)))
		}
		return typeMember{name: "readonly [" + strings.Join(parts, ", ") + "]", scope: caller}
	default:
		member := r.inferenceType(expression, caller)
		if value, numeric := numberLiteralValue(expression); numeric {
			member.name = strconv.FormatFloat(value, 'f', -1, 64)
		} else {
			member.name = argumentLiteralName(expression, member.name)
		}
		return member
	}
}

func (r *Result) genericInitializerSignature(binding *Binding) (genericSignature, bool) {
	variable, ok := binding.Declaration.(*syntax.Variable)
	if !ok || variable.TypeAnnotation != nil {
		return genericSignature{}, false
	}
	signature := genericSignatureOf(variable.Initializer)
	if len(signature.typeParameters) == 0 {
		return genericSignature{}, false
	}
	if signature.returnType == nil {
		if inferred, valid := callableValueSignature(r.typeMembers[variable.Initializer]); valid {
			signature.returnType = inferred.returnType
		}
	}
	return signature, true
}

// A property can declare a generic function or a set of call signatures.
// Use the declaration parser for its type parameters and nested callbacks.
func genericValueSignature(text string, arity int) (genericSignature, bool) {
	if strings.HasPrefix(text, "<") {
		arrow := topLevelTypeIndex(text, " => ")
		if arrow < 0 {
			return genericSignature{}, false
		}
		text = text[:arrow] + ": " + text[arrow+4:]
	} else if strings.HasPrefix(text, "{ <") && strings.HasSuffix(text, "}") {
		text = text[1 : len(text)-1]
	} else {
		return genericSignature{}, false
	}
	program := syntax.ParseDeclarations("interface Callable { " + text + " }")
	if program == nil || len(program.Body) != 1 {
		return genericSignature{}, false
	}
	if decl, ok := program.Body[0].(*syntax.Interface); ok {
		for _, item := range decl.Members {
			if method, ok := item.(*syntax.InterfaceMethod); ok && method.CallSignature && matchesCallableArity(method.Parameters, arity) {
				return genericSignatureOf(method), true
			}
		}
	}
	return genericSignature{}, false
}

// Select declared generic overloads by arity when ordinary call resolution
// cannot supply a compatible signature.
func (r *Result) invocationSignatureForCall(call *syntax.Call, caller *scope) (genericSignature, *scope) {
	signature, origin := r.callSignature(call.Callee, caller)
	if signature.returnType == nil {
		member := r.typeMembers[call.Callee]
		if member.scope != nil {
			if candidate, ok := genericValueSignature(member.name, len(call.Args)); ok {
				return candidate, member.scope
			}
		}
	} else if !matchesCallableArity(signature.parameters, len(call.Args)) {
		imported, owner := r.importedCalleeType(call.Callee, caller)
		for _, fn := range imported.AmbientSignatures {
			if len(fn.TypeParameters) > 0 && matchesCallableArity(fn.Parameters, len(call.Args)) {
				return genericSignatureOf(fn), owner.importScope(imported)
			}
		}
	}
	return signature, origin
}

func (r *Result) callSignature(node syntax.Node, s *scope) (genericSignature, *scope) {
	var name *syntax.Identifier
	switch node := node.(type) {
	case *syntax.Identifier:
		name = node
	case *syntax.Member:
		if !node.Computed {
			name, _ = node.Property.(*syntax.Identifier)
			if member := r.typeMembers[node]; member.method != nil {
				signature := genericSignatureOf(member.method)
				signature.receiver = r.expressionType(node.Object, s)
				return signature, member.scope
			}
			if signature, origin := r.promiseMethodSignature(node, s); origin != nil {
				return signature, origin
			}
			if signature, origin := r.runtimeArraySignature(node, name, s, false, false); origin != nil {
				return signature, origin
			}
			if _, extension := r.extensionMembers[node]; name != nil && !extension {
				member := primitiveMember(r.Types[node.Object], name.Name)
				if member.method != nil {
					return genericSignatureOf(member.method), standardGlobals()
				}
				if member.returnType != nil {
					return genericSignature{returnType: member.returnType}, standardGlobals()
				}
			}
		}
	}
	if binding := r.Bindings[name]; binding != nil {
		if binding.Name == nil && binding.runtimeType != "" && binding.Kind != "class" {
			if signature := runtimeCallSignature(binding.runtimeType); signature.returnType != nil {
				return signature, s
			}
		}
		signature := genericSignatureOf(binding.Declaration)
		if initializer, ok := r.genericInitializerSignature(binding); ok {
			return initializer, binding.declaredIn
		}
		if function, local := binding.Declaration.(*syntax.Function); local && function.ReturnType == nil &&
			!binding.overloaded && binding.Type != "any" && !function.Generator {
			signature.returnType = &syntax.Identifier{Name: binding.Type}
			signature.async = false
		}
		if class := binding.methodOwner; class != nil && len(class.TypeParameters) > 0 {
			return signature, r.methodCallScope(node, class, binding.declaredIn, s)
		}
		if len(signature.typeParameters) > 0 {
			return signature, s
		}
		// The lowered object type loses the interface's fields. Keep the
		// declared result for nullable interfaces as well as plain ones.
		if function, local := binding.Declaration.(*syntax.Function); local && function.ReturnType != nil &&
			strings.Contains(binding.Type, "object") && assertedNonNullType(binding.Type) == "object" {
			return signature, binding.declaredIn
		}
	}
	if member := r.typeMembers[node]; member.scope != nil {
		if signature, valid := callableValueSignature(member); valid {
			return signature, member.scope
		}
	}
	if item, owner := r.importedCalleeType(node, s); owner != nil {
		if signature := genericSignatureOf(item.Declaration); signature.returnType != nil {
			return signature, owner.importScope(item)
		}
	}
	return genericSignature{}, s
}

func (r *Result) importedCalleeType(node syntax.Node, caller *scope) (TypeImport, *scope) {
	root, path := importedCalleeName(node)
	if binding := r.Bindings[root]; binding != nil {
		if _, imported := binding.Declaration.(*syntax.Import); imported {
			for owner := caller; owner != nil; owner = owner.parent {
				if item := owner.importedType(path); item.Declaration != nil {
					return item, owner
				}
			}
		}
	}
	return TypeImport{}, nil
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

func (r *Result) runtimeArraySignature(member *syntax.Member, name *syntax.Identifier, caller *scope, predicate, accumulator bool) (genericSignature, *scope) {
	if name == nil {
		return genericSignature{}, nil
	}
	receiver, element := r.runtimeArrayReceiver(member.Object, r.receiverTypeWithArguments(member.Object))
	if receiver == "" {
		return genericSignature{}, nil
	}
	for _, declaration := range runtimeInterfaceDeclarations(receiver) {
		for _, entry := range declaration.Members {
			method, ok := entry.(*syntax.InterfaceMethod)
			if !ok || method.Name.Name != name.Name || method.ReturnType == nil {
				continue
			}
			guard := false
			if len(method.Parameters) > 0 && method.Parameters[0].TypeAnnotation != nil {
				_, result, callable := functionTypeParts(method.Parameters[0].TypeAnnotation.Name)
				guard = callable && predicateResult(result) != ""
			}
			if guard != predicate || predicate && predicateResult(method.ReturnType.Name) != "" {
				continue
			}
			if accumulator {
				// Look for the generic (callback, seed: U) => U overload.
				if len(method.TypeParameters) != 1 || len(method.Parameters) != 2 || method.Parameters[1].TypeAnnotation == nil ||
					method.ReturnType.Name != method.TypeParameters[0].Name.Name || method.Parameters[1].TypeAnnotation.Name != method.ReturnType.Name {
					continue
				}
			}
			origin := caller.child()
			value := r.expressionType(member.Object, caller)
			if len(declaration.TypeParameters) > 0 {
				item := typeMember{name: element, scope: caller}
				if base, declared := arrayReceiver(value.name); base == receiver && value.scope != nil {
					item = typeMember{name: declared, scope: value.scope}
				}
				origin.arguments = map[string]typeMember{declaration.TypeParameters[0].Name.Name: item}
			}
			signature := genericSignatureOf(method)
			signature.receiver = value
			return signature, origin
		}
	}
	return genericSignature{}, nil
}

func predicateResult(typeName string) string {
	target, result, found := strings.Cut(typeName, " is ")
	if found && typeIdentifier(target) {
		return result
	}
	return ""
}

func (r *Result) runtimeArrayPredicateSignature(call *syntax.Call, caller *scope) (genericSignature, *scope) {
	member, isMember := call.Callee.(*syntax.Member)
	if !isMember || member.Computed || len(call.Args) == 0 {
		return genericSignature{}, nil
	}
	if receiver, _ := r.runtimeArrayReceiver(member.Object, r.receiverTypeWithArguments(member.Object)); receiver == "" {
		return genericSignature{}, nil
	}
	value := r.inferenceType(call.Args[0], caller)
	if _, result, callable := functionTypeParts(value.name); !callable || predicateResult(result) == "" {
		return genericSignature{}, nil
	}
	name, _ := member.Property.(*syntax.Identifier)
	return r.runtimeArraySignature(member, name, caller, true, false)
}
