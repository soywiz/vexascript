package analysis

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

func (r *Result) validateLocalCall(call *syntax.Call, caller *scope) {
	if r.skipTypeChecks {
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
		}
	} else {
		member := r.typeMembers[call.Callee]
		if method, objectMethod := member.method.(*syntax.FunctionValue); objectMethod {
			signature = genericSignatureOf(method)
			origin = member.scope
		}
	}
	if origin == nil {
		return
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
	r.validateCallArguments(call.Args, name, signature.parameters, origin, caller)
}

func (r *Result) checkPrimitiveInvocation(callee syntax.Node, valueType, capability string) {
	switch primitiveType(valueType) {
	case "int", "number", "bigint", "long", "string", "boolean", "null", "undefined", "void":
		r.addIssue(callee, "MYL2000", "Type '%s' is not %s", valueType, capability)
	}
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

func (r *Result) validateClassConstruction(callee syntax.Node, arguments []syntax.Node, explicit []*syntax.Identifier, caller *scope) {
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
	class, origin := caller.classType(name.Name)
	if class == nil || class.Abstract {
		return
	}
	var constructor *syntax.Method
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			if constructor != nil {
				return
			}
			constructor = method
		}
	}
	var parameters []*syntax.Parameter
	if constructor != nil && class.PrimaryParameters == nil {
		parameters = constructor.Parameters
	} else if class.PrimaryParameters != nil {
		parameters = make([]*syntax.Parameter, len(class.PrimaryParameters))
		for i, parameter := range class.PrimaryParameters {
			parameters[i] = &syntax.Parameter{
				Base: parameter.Base, Name: parameter.Name, TypeAnnotation: parameter.TypeAnnotation, DefaultValue: parameter.DefaultValue,
			}
		}
	}
	if len(class.TypeParameters) != 0 {
		r.checkCallConstraints(name, arguments, explicit, parameters, class.TypeParameters, origin, caller)
		return
	}
	if parameters != nil || constructor != nil && class.PrimaryParameters == nil {
		r.validateCallArguments(arguments, name, parameters, origin, caller)
	}
}

func (r *Result) rememberClassInstance(node, callee syntax.Node, arguments []*syntax.Identifier, caller *scope) {
	name, identifier := callee.(*syntax.Identifier)
	binding := r.Bindings[name]
	if !identifier || len(arguments) == 0 || binding == nil || binding.Kind != "class" || binding.constructor != nil {
		return
	}
	types := make([]string, len(arguments))
	for i, argument := range arguments {
		types[i] = argument.Name
	}
	r.typeMembers[node] = typeMember{name: name.Name + "<" + strings.Join(types, ", ") + ">", scope: caller}
}

func (r *Result) methodCallScope(callee syntax.Node, class *syntax.Class, origin, caller *scope) *scope {
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(class.TypeParameters))
	var arguments []string
	receiverScope := caller
	if member, ok := callee.(*syntax.Member); ok {
		receiver := r.expressionType(member.Object, caller)
		base, inner, generic := strings.Cut(receiver.name, "<")
		if generic && base == class.Name.Name {
			arguments = splitTypeList(strings.TrimSuffix(inner, ">"), ',')
			receiverScope = receiver.scope
		}
	}
	for i, parameter := range class.TypeParameters {
		value := typeMember{name: "unknown", scope: origin}
		if i < len(arguments) {
			value = receiverScope.scopedArgument(arguments[i], make(map[aliasReference]bool))
		} else if parameter.DefaultType != nil {
			value = origin.scopedArgument(parameter.DefaultType.Name, make(map[aliasReference]bool))
		}
		local.arguments[parameter.Name.Name] = value
	}
	return local
}

func (r *Result) validateCallArguments(arguments []syntax.Node, name *syntax.Identifier, parameters []*syntax.Parameter, origin, caller *scope) {
	if slices.ContainsFunc(arguments, func(argument syntax.Node) bool {
		_, named := argument.(*syntax.NamedArgument)
		return named
	}) {
		r.validateNamedCallArguments(arguments, name, parameters, origin, caller)
		return
	}
	fixed := len(parameters)
	rest := fixed > 0 && parameters[fixed-1].Rest
	if rest {
		fixed--
	}
	required := 0
	for _, parameter := range parameters[:fixed] {
		if !parameter.Optional && parameter.DefaultValue == nil {
			required++
		}
	}
	provided := len(arguments)
	if provided < required {
		r.addIssue(name, "MYL2005", "Expected at least %d argument(s), but got %d", required, provided)
	} else if !rest && provided > fixed {
		r.addIssue(name, "MYL2006", "Expected at most %d argument(s), but got %d", fixed, provided)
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

func (r *Result) validateNamedCallArguments(arguments []syntax.Node, name *syntax.Identifier, parameters []*syntax.Parameter, origin, caller *scope) {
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
		if !parameter.Optional && parameter.DefaultValue == nil && !parameter.Rest && !provided[parameter] {
			r.addIssue(name, "MYL2000", "Missing required argument for parameter '%s'", parameterDisplayName(parameter))
		}
	}
}

func parameterDisplayName(parameter *syntax.Parameter) string {
	if name, ok := parameter.Name.(*syntax.Identifier); ok {
		return name.Name
	}
	return ""
}

func (r *Result) validateArgument(argument syntax.Node, parameter *syntax.Parameter, position int, origin, caller *scope, restElement bool) {
	name := parameterDisplayName(parameter)
	if parameter.TypeAnnotation == nil || name == "" {
		return
	}
	target := (typeMember{name: parameter.TypeAnnotation.Name, scope: origin}).comparisonType()
	expected := target.name
	if restElement {
		if element, _, array := arrayType(expected); array {
			expected = element
		}
	}
	actual := r.Types[argument]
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
	if parameter.Optional {
		accepted += " | undefined"
	}
	target.name = accepted
	if actual == "" || actual == "unknown" || expected == "" || r.expressionAssignable(argument, actual, accepted) ||
		r.annotatedAssignable(argument, actual, source, target) {
		return
	}
	if dependsOnLiteral(expected) {
		actual = argumentLiteralName(argument, actual)
	}
	actual, expected = r.recordDiagnosticLabels(argument, actual, expected, target.scope)
	actual = optionalTypeLabel(actual)
	if parameter.Optional {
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
