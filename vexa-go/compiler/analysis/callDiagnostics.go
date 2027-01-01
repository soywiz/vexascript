package analysis

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func calleeIdentifier(node syntax.Node) *syntax.Identifier {
	var name *syntax.Identifier
	switch callee := node.(type) {
	case *syntax.Identifier:
		name = callee
	case *syntax.Member:
		if !callee.Computed {
			name, _ = callee.Property.(*syntax.Identifier)
		}
	}
	return name
}

func (r *Result) declaredCallSignature(callee syntax.Node, binding *Binding, caller *scope) (genericSignature, *scope) {
	origin := binding.declaredIn
	if origin == nil {
		origin = caller
	}
	if binding.methodOwner != nil && len(binding.methodOwner.TypeParameters) > 0 {
		origin = r.methodCallScope(callee, binding.methodOwner, origin, caller)
	}
	return genericSignatureOf(binding.Declaration), origin
}

func (r *Result) validateLocalCall(call *syntax.Call, caller *scope, objectArgument bool) {
	if r.skipTypeChecks || call.TemplateParts != nil {
		return
	}
	name := calleeIdentifier(call.Callee)
	if name == nil || call.ReceiverBlockShorthand {
		return
	}
	var signature genericSignature
	var origin *scope
	if binding := r.Bindings[name]; binding != nil {
		if binding.overloaded {
			return
		}
		switch binding.Declaration.(type) {
		case *syntax.Import:
			if binding.Type == "unknown" {
				r.addIssue(call.Callee, CodeSemanticError, "Type 'unknown' is not callable")
			}
			if item, owner := r.importedCalleeType(call.Callee, caller); owner != nil {
				function, ok := item.Declaration.(*syntax.Function)
				if !ok {
					return
				}
				signature, origin = genericSignatureOf(function), owner.importScope(item)
				if !slices.ContainsFunc(function.Parameters, hasInlineImportAnnotation) {
					if len(item.AmbientSignatures) > 1 || len(r.overloads[binding]) != 0 {
						return
					}
					if objectArgument && len(function.TypeParameters) == 0 {
						r.checkContextualObjectArguments(call, signature, nil, origin, caller)
					}
					check := callCheck{Result: r, origin: origin, caller: caller, imported: true}
					check.validateSignature(call, signature)
					return
				}
			}
		case *syntax.Function, *syntax.Method:
			signature, origin = r.declaredCallSignature(call.Callee, binding, caller)
		case *syntax.Variable, *syntax.Parameter:
			r.checkPrimitiveInvocation(call.Callee, binding.Type, "callable")
			if selected, owner := r.selectedAmbientOverload(call, caller); selected != nil {
				signature, origin = genericSignatureOf(selected), owner
				break
			}
			member := binding.member
			if member.scope == nil {
				member = typeMember{name: binding.Type, scope: binding.declaredIn}
			}
			if initializer, known := r.genericInitializerSignature(binding); known {
				signature, origin = initializer, binding.declaredIn
			} else if inferred, known := callableValueSignature(member); known {
				signature, origin = inferred, member.scope
			}
		}
	} else {
		member := r.typeMembers[call.Callee]
		switch method := member.method.(type) {
		case *syntax.Function:
			signature, origin = genericSignatureOf(method), member.scope
		case *syntax.FunctionValue:
			signature, origin = genericSignatureOf(method), member.scope
		case *syntax.Method:
			if member.scope.filePath() != "" && !member.scope.isPackageDependency() {
				origin = member.scope
				signature = genericSignatureOf(method)
			}
		default:
			if selection, ok := call.Callee.(*syntax.Member); ok {
				_, extension := r.ExtensionCalls[call]
				if !extension {
					method := primitiveMethod(r.Types[selection.Object], name.Name)
					if method == nil {
						method = r.runtimeGlobalMethod(selection.Object, name.Name)
					}
					if method != nil {
						signature, origin = genericSignatureOf(method), standardGlobals()
					}
				}
			}
		}
	}
	if origin == nil {
		if selection, ok := call.Callee.(*syntax.Member); ok {
			if _, extension := r.ExtensionCalls[call]; !extension {
				r.checkNonCallableMember(selection, name, caller)
			}
		}
		return
	}
	r.validateCallSignature(call, signature, origin, caller)
}

type callCheck struct {
	*Result
	origin, caller *scope
	imported       bool
	typeParameters []*syntax.TypeParameter
}

func (r *Result) validateCallSignature(call *syntax.Call, signature genericSignature, origin, caller *scope) {
	callCheck{Result: r, origin: origin, caller: caller}.validateSignature(call, signature)
}

func (r callCheck) validateSignature(call *syntax.Call, signature genericSignature) {
	if r.skipTypeChecks || call.TemplateParts != nil {
		return
	}
	name, location := call.Callee, syntax.Node(call)
	if member, ok := name.(*syntax.Member); ok {
		name, location = member.Property, member.Property
	}
	if len(call.TypeArguments) > len(signature.typeParameters) {
		r.addIssue(name, CodeSemanticError, "Expected at most %d type argument(s), but got %d", len(signature.typeParameters), len(call.TypeArguments))
	}
	if len(signature.typeParameters) != 0 {
		r.checkCallConstraints(name, call.Args, call.TypeArguments, signature.parameters, signature.typeParameters, r.origin, r.caller)
		if len(call.TypeArguments) != len(signature.typeParameters) {
			return
		}
		r.origin = explicitCallTypes(signature.typeParameters, call.TypeArguments, r.origin, r.caller)
		r.typeParameters = signature.typeParameters
	}
	r.validateArguments(call.Args, location, signature.parameters)
}

func hasInlineImportAnnotation(parameter *syntax.Parameter) bool {
	return parameter.TypeAnnotation != nil && strings.Contains(parameter.TypeAnnotation.Name, "import(")
}

func (r *Result) checkArrayFromCallback(call *syntax.Call, signature genericSignature, inferred map[string]typeMember, origin, caller *scope) {
	if len(call.Args) < 2 || len(signature.parameters) < 2 {
		return
	}
	argument := call.Args[1]
	parameter := signature.parameters[1]
	actual := r.inferenceType(argument, caller)
	source, callable := callableValueSignature(actual)
	if !callable {
		return
	}
	local := origin.withInferredArguments(inferred)
	expected := typeMember{name: parameter.TypeAnnotation.Name, scope: local}
	if compatible, checked := r.callableAssignments(actual, expected); !checked || compatible {
		return
	}
	target, _ := callableValueSignature(expected)
	for index := range min(len(source.parameters), len(target.parameters)) {
		source.parameters[index].Name = target.parameters[index].Name
	}
	actualLabel := contractMember{method: true, parameters: source.parameters,
		typeRef: typeMember{name: source.returnType.Name, scope: actual.scope}}.label()
	expectedLabel := callableAssignmentLabel(expected)
	r.addIssue(argument, CodeCallArgumentTypeMismatch, "Argument 2 of type '%s' is not assignable to parameter '%s' of type '%s'",
		actualLabel, parameterDisplayName(parameter), expectedLabel)
	r.nestedTypeMismatch(argument, actualLabel, expectedLabel)
}

func (origin *scope) withInferredArguments(inferred map[string]typeMember) *scope {
	if inferred == nil {
		return origin
	}
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(inferred))
	for name, value := range inferred {
		if value.scope != nil {
			local.arguments[name] = value
		}
	}
	return local
}

func (r *Result) checkContextualObjectArguments(call *syntax.Call, signature genericSignature, inferred map[string]typeMember, origin, caller *scope) {
	if inferred != nil && len(call.TypeArguments) == len(signature.typeParameters) {
		return
	}
	local := origin.withInferredArguments(inferred)
	for index, argument := range call.Args {
		object := objectLiteralForExpression(argument)
		if object == nil {
			continue
		}
		parameter := callParameter(signature.parameters, argument, index)
		if parameter == nil || parameter.TypeAnnotation == nil {
			continue
		}
		expected := typeMember{name: parameter.TypeAnnotation.Name, scope: local}
		actual := r.inferenceType(object, caller)
		if actual.shape == nil || inferred == nil && !expected.canCheckImportedObject(object, actual.shape) {
			continue
		}
		fields, known := expected.record(make(map[aliasReference]bool))
		if !known {
			continue
		}
		if inferred == nil {
			if !r.assignableObjectFields(actual.shape, fields, nil) {
				r.reportObjectArgumentMismatch(object, index, parameter, actual, expected.objectLiteralLabel())
			}
			continue
		}
		for _, required := range fields.fields {
			if required.member.method == nil {
				continue
			}
			provided, found := actual.shape.field(required.name)
			if !found {
				continue
			}
			target := typeMember{name: fieldContractMember(required).label(), scope: required.member.scope}
			if compatible, checked := r.callableAssignments(provided.member, target); checked && !compatible {
				r.reportObjectArgumentMismatch(object, index, parameter, actual, expected.resolvedName(make(map[aliasReference]bool)))
				break
			}
		}
	}
}

func (r *Result) reportObjectArgumentMismatch(object *syntax.Object, index int, parameter *syntax.Parameter, actual typeMember, expected string) {
	label := structuralAssignmentDiagnostic(actual)
	r.addIssue(object, CodeCallArgumentTypeMismatch, "Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'",
		index+1, label, parameterDisplayName(parameter), expected)
	r.nestedTypeMismatch(object, label, expected)
}

func (r *Result) checkPrimitiveInvocation(callee syntax.Node, valueType, capability string) {
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "string", "boolean", "null", "undefined", "void":
		r.addIssue(callee, CodeSemanticError, "Type '%s' is not %s", valueType, capability)
	}
}

func (r *Result) checkNonCallableMember(member *syntax.Member, name *syntax.Identifier, caller *scope) {
	receiver := r.expressionType(member.Object, caller)
	base, _ := typeReference(receiver.name)
	class, origin := receiver.scope.classType(base)
	declaration, _ := declaredClassMember(class, origin, name.Name)
	switch declaration.(type) {
	case *syntax.Field, *syntax.PrimaryParameter, *syntax.Parameter:
	default:
		return
	}
	valueType := r.Types[member]
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "string", "boolean":
		r.checkPrimitiveInvocation(member, valueType, "callable")
		path, _ := r.MemberSource(member)
		if r.scopedBindings != nil && path != "" && path != caller.filePath() {
			receiver := r.TextualType(member.Object)
			r.CrossFileIssues = append(r.CrossFileIssues, Issue{
				Code: CodeTypeMismatch, Range: name.Range,
				Message: fmt.Sprintf("Property '%s' of type '%s' is not callable", name.Name, receiver),
			})
		}
	}
}

func (s *scope) isPackageDependency() bool {
	for current := s; current != nil; current = current.parent {
		if current.packageDependency {
			return true
		}
		if current.sourcePath != "" {
			return false
		}
	}
	return false
}

func explicitCallTypes(parameters []*syntax.TypeParameter, types []*syntax.Identifier, origin, caller *scope) *scope {
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(parameters))
	seen := make(map[aliasReference]bool)
	for index, parameter := range parameters {
		local.arguments[parameter.Name.Name] = caller.scopedArgument(types[index].Name, seen)
	}
	return local
}

func (r *Result) validateClassConstruction(callee syntax.Node, arguments []syntax.Node, explicit []*syntax.Identifier, caller *scope, arityLocation syntax.Node) {
	if r.skipTypeChecks {
		return
	}
	name, identifier := callee.(*syntax.Identifier)
	if !identifier {
		return
	}
	binding := r.Bindings[name]
	if binding == nil {
		return
	}
	if binding.Kind != "class" {
		r.checkPrimitiveInvocation(callee, r.Types[callee], "constructable")
		return
	}
	if constructor := binding.constructor; constructor != nil {
		limit := len(constructor.TypeParameters)
		if alternative := binding.valueConstructor; alternative != nil {
			limit = max(limit, len(alternative.TypeParameters))
		}
		if len(explicit) > limit {
			r.addIssue(name, CodeSemanticError, "Expected at most %d type argument(s), but got %d", limit, len(explicit))
		}
	}
	class, origin := caller.classType(name.Name)
	if class == nil || class.Abstract {
		return
	}
	parameters, known := classConstructorParameters(class)
	if !known {
		if method := r.selectConstructorOverload(class, arguments, explicit, origin, caller); method != nil {
			if r.selectedConstructors == nil {
				r.selectedConstructors = make(map[syntax.Node]*syntax.Method)
			}
			r.selectedConstructors[callee] = method
			parameters, known = method.Parameters, true
		}
	}
	if len(class.TypeParameters) != 0 {
		r.checkCallConstraints(name, arguments, explicit, parameters, class.TypeParameters, origin, caller)
		return
	}
	if !known {
		parameters, origin, known = r.inheritedClassConstructor(class, origin)
	}
	if known {
		r.validateCallArguments(arguments, arityLocation, parameters, origin, caller)
	}
}

func (r *Result) methodCallScope(callee syntax.Node, class *syntax.Class, origin, caller *scope) *scope {
	if member, ok := callee.(*syntax.Member); ok {
		return classInstanceScope(r.expressionType(member.Object, caller), class, origin)
	}
	return specializeClass(class, origin, nil, caller)
}

func (r *Result) validateCallArguments(arguments []syntax.Node, location syntax.Node, parameters []*syntax.Parameter, origin, caller *scope) {
	callCheck{Result: r, origin: origin, caller: caller}.validateArguments(arguments, location, parameters)
}

func (r callCheck) validateArguments(arguments []syntax.Node, location syntax.Node, parameters []*syntax.Parameter) {
	if slices.ContainsFunc(arguments, func(argument syntax.Node) bool {
		_, named := argument.(*syntax.NamedArgument)
		return named
	}) {
		if call, ok := location.(*syntax.Call); ok {
			location = call.Callee
		}
		r.validateNamedCallArguments(arguments, location, parameters)
		return
	}
	fixed := len(parameters)
	rest := fixed > 0 && parameters[fixed-1].Rest
	if rest {
		fixed--
	}
	required := 0
	for _, parameter := range parameters[:fixed] {
		if !omittableParameter(parameter, r.origin) {
			required++
		}
	}
	provided := len(arguments)
	if provided < required {
		r.addIssue(location, CodeCallTooFewArguments, "Expected at least %d argument(s), but got %d", required, provided)
	} else if !rest && provided > fixed {
		r.addIssue(location, CodeCallTooManyArguments, "Expected at most %d argument(s), but got %d", fixed, provided)
		for i := fixed; i < provided; i++ {
			r.addIssue(arguments[i], CodeCallUnexpectedArgument, "Unexpected argument %d; function expects at most %d argument(s)", i+1, fixed)
		}
	}
	for i, argument := range arguments {
		parameter := callParameter(parameters, argument, i)
		if parameter != nil {
			r.validateArgument(argument, parameter, i+1, parameter.Rest)
		}
	}
}

func (r callCheck) validateNamedCallArguments(arguments []syntax.Node, name syntax.Node, parameters []*syntax.Parameter) {
	provided := make(map[*syntax.Parameter]bool, len(parameters))
	position := 0
	for _, argument := range arguments {
		parameter := callParameter(parameters, argument, position)
		value := argument
		location := argument
		if named, ok := argument.(*syntax.NamedArgument); ok {
			if parameter == nil {
				r.addIssue(named.Name, CodeSemanticError, "No parameter named '%s'", named.Name.Name)
				continue
			}
			value, location = named.Value, named.Name
		} else {
			position++
		}
		if parameter == nil {
			continue
		}
		if !parameter.Rest && provided[parameter] {
			r.addIssue(location, CodeSemanticError, "Parameter '%s' specified more than once", parameterDisplayName(parameter))
		}
		provided[parameter] = true
		r.validateArgument(value, parameter, 0, false)
	}
	for _, parameter := range parameters {
		if !omittableParameter(parameter, r.origin) && !parameter.Rest && !provided[parameter] {
			r.addIssue(name, CodeSemanticError, "Missing required argument for parameter '%s'", parameterDisplayName(parameter))
		}
	}
}

func omittableParameter(parameter *syntax.Parameter, origin *scope) bool {
	return parameter.Optional || parameter.DefaultValue != nil || parameter.TypeAnnotation != nil &&
		slices.Contains(splitTypeList(origin.resolveType(parameter.TypeAnnotation.Name), '|'), "void")
}

func parameterDisplayName(parameter *syntax.Parameter) string {
	if name, ok := parameter.Name.(*syntax.Identifier); ok {
		return name.Name
	}
	return ""
}

func (r callCheck) validateArgument(argument syntax.Node, parameter *syntax.Parameter, position int, restElement bool) {
	origin, caller := r.origin, r.caller
	name := parameterDisplayName(parameter)
	annotation := typeName(parameter.TypeAnnotation, "")
	if annotation == "" && parameter.DefaultValue != nil {
		annotation = r.Types[parameter.DefaultValue]
		if annotation == "" {
			if literal, ok := parameter.DefaultValue.(*syntax.Literal); ok {
				annotation = literalType(literal)
			}
		}
	}
	if name == "" || annotation == "" {
		return
	}
	declared := typeMember{name: annotation, scope: origin}
	target := declared.comparisonType()
	expected := target.name
	if restElement {
		if element, _, array := arrayType(expected); array {
			expected = element
		}
	}
	actual := r.Types[argument]
	// Imported structural types may lose fields and literal unions may have
	// widened. Object literals use the contextual check in their original scope.
	if r.imported {
		_, literal := argument.(*syntax.Literal)
		if !primitiveAssignmentType(expected) || !literal && dependsOnLiteral(expected) {
			return
		}
	}
	if callable := r.expressionType(argument, caller); strings.Contains(callable.name, ".(") || strings.Contains(target.name, ".(") {
		if compatible, checked := r.callableAssignments(callable, target); checked && compatible {
			return
		}
	}
	source := caller
	location := argument.Location()
	if spread, ok := argument.(*syntax.Spread); ok {
		actual = r.Types[spread.Argument]
		source = r.expressionScope(spread.Argument, caller)
		if element, _, array := arrayType(actual); array {
			actual = element
		}
		location.End = location.Start
		location.End.Offset += 3
		location.End.Column += 3
	}
	accepted := expected
	optional := parameter.Optional || parameter.DefaultValue != nil
	if optional {
		accepted += " | undefined"
	}
	target.name = accepted
	if actual == "" || actual == "unknown" || expected == "" {
		return
	}
	member := r.typeMembers[argument]
	var compatible, checked bool
	if !restElement && objectLiteralForExpression(argument) != nil {
		compatible, checked = r.assignObjectLiteral(member, declared, nil)
	}
	if checked {
		if compatible {
			return
		}
		actual, expected = structuralAssignmentDiagnostic(member), declared.objectLiteralLabel()
	} else if r.expressionAssignable(argument, actual, accepted) || r.annotatedAssignable(argument, actual, source, target) {
		return
	}
	label, named := declared.namespaceAliasLabel()
	constrained := slices.ContainsFunc(r.typeParameters, func(parameter *syntax.TypeParameter) bool {
		return parameter.Name.Name == annotation && parameter.Constraint != nil
	})
	if constrained || dependsOnLiteral(expected) || named && dependsOnLiteral(origin.resolveType(strings.TrimSuffix(annotation, "?"))) {
		actual = argumentLiteralName(argument, actual)
	}
	actual, expected = r.recordDiagnosticLabels(argument, actual, expected, target.scope)
	actual = optionalTypeLabel(r.typeMembers[argument].diagnosticLabel(actual))
	if named && !restElement {
		expected = label
	}
	if r.imported {
		expected = optionalTypeLabel(expected)
	}
	if optional {
		alternatives := splitTypeList(expected, '|')
		if !slices.Contains(alternatives, "undefined") {
			alternatives = append(alternatives, "undefined")
		}
		expected = optionalTypeLabel(strings.Join(alternatives, " | "))
	}
	if position != 0 {
		r.Issues = append(r.Issues, Issue{
			Code: CodeCallArgumentTypeMismatch, Range: location,
			Message: fmt.Sprintf("Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'", position, actual, name, expected),
		})
	} else {
		r.addIssue(argument, CodeSemanticError, "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, name, expected)
	}
	r.nestedTypeMismatch(argument, actual, expected)
}

func dependsOnLiteral(name string) bool {
	for _, operator := range []rune{'|', '&'} {
		if members := splitTypeList(name, operator); len(members) > 1 {
			return slices.ContainsFunc(members, dependsOnLiteral)
		}
	}
	_, literal := literalPrimitive(name)
	return literal
}

func argumentLiteralName(argument syntax.Node, fallback string) string {
	if literal, ok := argument.(*syntax.Literal); ok {
		switch literal.Kind {
		case syntax.StringLiteral:
			quoted, _ := literal.Value.(lexer.Text).MarshalJSON()
			return string(quoted)
		case syntax.BooleanLiteral:
			return strconv.FormatBool(literal.Value.(bool))
		}
	}
	if fallback == "number" {
		if value, numeric := numberLiteralValue(argument); numeric {
			return strconv.FormatFloat(value, 'f', -1, 64)
		}
	}
	return fallback
}
