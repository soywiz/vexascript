package analysis

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) validateLocalCall(call *syntax.Call, caller *scope) {
	if r.skipTypeChecks || call.TemplateParts != nil {
		return
	}
	var name *syntax.Identifier
	switch callee := call.Callee.(type) {
	case *syntax.Identifier:
		name = callee
	case *syntax.Member:
		if !callee.Computed {
			name, _ = callee.Property.(*syntax.Identifier)
		}
	}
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
				r.addIssue(call.Callee, "MYL2000", "Type 'unknown' is not callable")
			}
			if item, owner := r.importedCalleeType(call.Callee, caller); owner != nil && !item.PackageDependency {
				if function, ok := item.Declaration.(*syntax.Function); ok && slices.ContainsFunc(function.Parameters, hasInlineImportAnnotation) {
					// Inline annotations need the declaration's module resolver.
					signature, origin = genericSignatureOf(function), owner.importScope(item)
				}
			}
		case *syntax.Function, *syntax.Method:
			signature = genericSignatureOf(binding.Declaration)
			origin = binding.declaredIn
			if origin == nil {
				origin = caller
			}
			if binding.methodOwner != nil && len(binding.methodOwner.TypeParameters) > 0 {
				origin = r.methodCallScope(call.Callee, binding.methodOwner, origin, caller)
			}
		case *syntax.Variable, *syntax.Parameter:
			r.checkPrimitiveInvocation(call.Callee, binding.Type, "callable")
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
				signature = genericSignatureOf(r.projectedOverload(call, method, member, caller))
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

func (r *Result) validateCallSignature(call *syntax.Call, signature genericSignature, origin, caller *scope) {
	if r.skipTypeChecks || call.TemplateParts != nil {
		return
	}
	name, location := call.Callee, syntax.Node(call)
	if member, ok := name.(*syntax.Member); ok {
		name, location = member.Property, member.Property
	}
	if len(call.TypeArguments) > len(signature.typeParameters) {
		r.addIssue(name, "MYL2000", "Expected at most %d type argument(s), but got %d", len(signature.typeParameters), len(call.TypeArguments))
	}
	if len(signature.typeParameters) != 0 {
		r.checkCallConstraints(name, call.Args, call.TypeArguments, signature.parameters, signature.typeParameters, origin, caller)
		if len(call.TypeArguments) != len(signature.typeParameters) {
			return
		}
		origin = explicitCallTypes(signature.typeParameters, call.TypeArguments, origin, caller)
	}
	r.validateCallArguments(call.Args, location, signature.parameters, origin, caller)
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
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(inferred))
	for name, value := range inferred {
		if value.scope != nil {
			local.arguments[name] = value
		}
	}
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
	r.addIssue(argument, "MYL2008", "Argument 2 of type '%s' is not assignable to parameter '%s' of type '%s'",
		actualLabel, parameterDisplayName(parameter), expectedLabel)
	r.nestedTypeMismatch(argument, actualLabel, expectedLabel)
}

func (r *Result) checkContextualObjectArguments(call *syntax.Call, signature genericSignature, inferred map[string]typeMember, origin, caller *scope) {
	if len(call.TypeArguments) == len(signature.typeParameters) {
		return
	}
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(inferred))
	for name, value := range inferred {
		if value.scope != nil {
			local.arguments[name] = value
		}
	}
	for index, argument := range call.Args {
		object, literal := argument.(*syntax.Object)
		if !literal {
			continue
		}
		parameter := callParameter(signature.parameters, object, index)
		if parameter == nil || parameter.TypeAnnotation == nil {
			continue
		}
		expected := typeMember{name: parameter.TypeAnnotation.Name, scope: local}
		fields, known := expected.record(make(map[aliasReference]bool))
		actual := r.inferenceType(object, caller)
		if !known || actual.shape == nil {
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
				actualLabel := structuralAssignmentDiagnostic(actual)
				expectedLabel := expected.resolvedName(make(map[aliasReference]bool))
				r.addIssue(object, "MYL2008", "Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'",
					index+1, actualLabel, parameterDisplayName(parameter), expectedLabel)
				r.nestedTypeMismatch(object, actualLabel, expectedLabel)
				break
			}
		}
	}
}

func (r *Result) checkPrimitiveInvocation(callee syntax.Node, valueType, capability string) {
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "string", "boolean", "null", "undefined", "void":
		r.addIssue(callee, "MYL2000", "Type '%s' is not %s", valueType, capability)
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
				Code: "MYL2002", Range: name.Range,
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

func (r *Result) validateBaseConstructorCall(class *syntax.Class, ctor *scope) {
	if class.ExtendsType == nil || class.PrimaryParameters == nil && class.ExtendsArguments == nil {
		return
	}
	for _, argument := range class.ExtendsArguments {
		r.expression(argument, ctor)
	}
	base, arguments := typeReference(class.ExtendsType.Name)
	parent, origin := ctor.classType(base)
	if parent == nil {
		return
	}
	if binding := ctor.lookup(base); binding != nil && binding.Declaration == parent {
		r.Bindings[class.ExtendsType] = binding
	}
	if r.skipTypeChecks {
		return
	}
	if parameters, known := classConstructorParameters(parent); known {
		origin = specializeClass(parent, origin, arguments, ctor)
		r.validateCallArguments(class.ExtendsArguments, class.ExtendsType, parameters, origin, ctor)
	}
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
			r.addIssue(name, "MYL2000", "Expected at most %d type argument(s), but got %d", limit, len(explicit))
		}
	}
	class, origin := caller.classType(name.Name)
	if class == nil || class.Abstract {
		return
	}
	parameters, known := classConstructorParameters(class)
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

func (r *Result) inheritedClassConstructor(class *syntax.Class, origin *scope) ([]*syntax.Parameter, *scope, bool) {
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] && class.ExtendsType != nil {
		seen[class] = true
		if slices.ContainsFunc(class.Members, func(member syntax.Node) bool {
			method, ok := member.(*syntax.Method)
			return ok && method.Name.Name == "constructor"
		}) {
			break
		}
		name := class.ExtendsType.Name
		if factory := r.BaseFactories[class.ExtendsType]; factory != nil {
			name = strings.TrimPrefix(r.Types[factory], "typeof ")
		} else if class.ExtendsArguments != nil {
			break
		}
		base, arguments := typeReference(name)
		parent, parentScope := origin.classType(base)
		if parent == nil {
			break
		}
		origin = specializeClass(parent, parentScope, arguments, origin)
		class = parent
		if parameters, known := classConstructorParameters(class); known {
			return parameters, origin, true
		}
	}
	return nil, nil, false
}

func classConstructorParameters(class *syntax.Class) ([]*syntax.Parameter, bool) {
	var constructor *syntax.Method
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			if constructor != nil {
				return nil, false
			}
			constructor = method
		}
	}
	if class.PrimaryParameters != nil {
		parameters := make([]*syntax.Parameter, len(class.PrimaryParameters))
		for i, parameter := range class.PrimaryParameters {
			parameters[i] = &syntax.Parameter{
				Base: parameter.Base, Name: parameter.Name, TypeAnnotation: parameter.TypeAnnotation, DefaultValue: parameter.DefaultValue,
			}
		}
		return parameters, true
	}
	if constructor != nil {
		return constructor.Parameters, true
	}
	return nil, !class.Declared && class.ExtendsType == nil
}

func (r *Result) methodCallScope(callee syntax.Node, class *syntax.Class, origin, caller *scope) *scope {
	if member, ok := callee.(*syntax.Member); ok {
		return classInstanceScope(r.expressionType(member.Object, caller), class, origin)
	}
	return specializeClass(class, origin, nil, caller)
}

func (r *Result) validateCallArguments(arguments []syntax.Node, location syntax.Node, parameters []*syntax.Parameter, origin, caller *scope) {
	if slices.ContainsFunc(arguments, func(argument syntax.Node) bool {
		_, named := argument.(*syntax.NamedArgument)
		return named
	}) {
		if call, ok := location.(*syntax.Call); ok {
			location = call.Callee
		}
		r.validateNamedCallArguments(arguments, location, parameters, origin, caller)
		return
	}
	fixed := len(parameters)
	rest := fixed > 0 && parameters[fixed-1].Rest
	if rest {
		fixed--
	}
	required := 0
	for _, parameter := range parameters[:fixed] {
		if !omittableParameter(parameter, origin) {
			required++
		}
	}
	provided := len(arguments)
	if provided < required {
		r.addIssue(location, "MYL2005", "Expected at least %d argument(s), but got %d", required, provided)
	} else if !rest && provided > fixed {
		r.addIssue(location, "MYL2006", "Expected at most %d argument(s), but got %d", fixed, provided)
		for i := fixed; i < provided; i++ {
			r.addIssue(arguments[i], "MYL2007", "Unexpected argument %d; function expects at most %d argument(s)", i+1, fixed)
		}
	}
	for i, argument := range arguments {
		parameter := callParameter(parameters, argument, i)
		if parameter != nil {
			r.validateArgument(argument, parameter, i+1, origin, caller, parameter.Rest)
		}
	}
}

func (r *Result) validateNamedCallArguments(arguments []syntax.Node, name syntax.Node, parameters []*syntax.Parameter, origin, caller *scope) {
	provided := make(map[*syntax.Parameter]bool, len(parameters))
	position := 0
	for _, argument := range arguments {
		parameter := callParameter(parameters, argument, position)
		value := argument
		location := argument
		if named, ok := argument.(*syntax.NamedArgument); ok {
			if parameter == nil {
				r.addIssue(named.Name, "MYL2000", "No parameter named '%s'", named.Name.Name)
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
			r.addIssue(location, "MYL2000", "Parameter '%s' specified more than once", parameterDisplayName(parameter))
		}
		provided[parameter] = true
		r.validateArgument(value, parameter, 0, origin, caller, false)
	}
	for _, parameter := range parameters {
		if !omittableParameter(parameter, origin) && !parameter.Rest && !provided[parameter] {
			r.addIssue(name, "MYL2000", "Missing required argument for parameter '%s'", parameterDisplayName(parameter))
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

func (r *Result) validateArgument(argument syntax.Node, parameter *syntax.Parameter, position int, origin, caller *scope, restElement bool) {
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
	if actual == "" || actual == "unknown" || expected == "" || r.expressionAssignable(argument, actual, accepted) ||
		r.annotatedAssignable(argument, actual, source, target) {
		return
	}
	label, named := declared.namespaceAliasLabel()
	if dependsOnLiteral(expected) || named && dependsOnLiteral(origin.resolveType(strings.TrimSuffix(annotation, "?"))) {
		actual = argumentLiteralName(argument, actual)
	}
	actual, expected = r.recordDiagnosticLabels(argument, actual, expected, target.scope)
	actual = optionalTypeLabel(r.typeMembers[argument].diagnosticLabel(actual))
	if named && !restElement {
		expected = label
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
			Code: "MYL2008", Range: location,
			Message: fmt.Sprintf("Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'", position, actual, name, expected),
		})
	} else {
		r.addIssue(argument, "MYL2000", "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, name, expected)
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
