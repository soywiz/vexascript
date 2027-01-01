package analysis

import (
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) checkCallConstraints(name syntax.Node, arguments []syntax.Node, explicit []*syntax.Identifier, parameters []*syntax.Parameter, types []*syntax.TypeParameter, origin, caller *scope) {
	if len(types) == 0 {
		return
	}
	provided := make(map[string]typeMember, len(types))
	seen := make(map[aliasReference]bool)
	for index, parameter := range types {
		var value typeMember
		if index < len(explicit) {
			value = caller.scopedArgument(explicit[index].Name, seen)
		}
		provided[parameter.Name.Name] = value
	}
	local := origin.child()
	local.arguments = provided
	for index, argument := range arguments {
		if parameter := callParameter(parameters, argument, index); parameter != nil && parameter.TypeAnnotation != nil {
			pattern := parameter.TypeAnnotation.Name
			value := r.inferenceType(argument, caller)
			if typeIndex := slices.IndexFunc(types, func(item *syntax.TypeParameter) bool { return item.Name.Name == pattern }); typeIndex >= 0 {
				if target := types[typeIndex].Constraint; target != nil && r.preserveConstraintLiteral(name, target.Name, local) {
					if named, ok := argument.(*syntax.NamedArgument); ok {
						argument = named.Value
					}
					value.name = argumentLiteralName(argument, value.name)
				}
			}
			inferCallArgument(pattern, value, provided)
		}
	}
	for _, parameter := range types {
		r.checkTypeConstraint(name, parameter, provided[parameter.Name.Name], local)
	}
}

func (r *Result) preserveConstraintLiteral(callee syntax.Node, constraint string, origin *scope) bool {
	resolved := origin.resolveType(constraint)
	if dependsOnLiteral(resolved) {
		return true
	}
	base, _ := typeReference(constraint)
	// Generic functions retain primitive literals, class constructors widen them.
	primitive := resolved == "number" || resolved == "string" || resolved == "boolean"
	if name, ok := callee.(*syntax.Identifier); ok && (primitive || r.Interface(base) != nil) {
		binding := r.Bindings[name]
		return binding != nil && binding.Kind != "class"
	}
	return false
}

func (r *Result) checkNamedTypeConstraints(annotation *syntax.Identifier, origin *scope) {
	base, arguments := typeReference(annotation.Name)
	if len(arguments) == 0 || !typeIdentifier(base) {
		return
	}
	var parameters []*syntax.TypeParameter
	var declaration *scope
	if class, owner := origin.classType(base); class != nil {
		parameters, declaration = class.TypeParameters, owner
	} else {
		for current := origin; current != nil; current = current.parent {
			if alias, found := current.aliasAt(base); found {
				parameters, declaration = alias.parameters, alias.scope
				break
			}
		}
	}
	if len(parameters) == 0 {
		return
	}
	local := declaration.child()
	local.arguments = make(map[string]typeMember, len(parameters))
	for index, argument := range arguments[:min(len(parameters), len(arguments))] {
		local.arguments[parameters[index].Name.Name] = typeMember{name: argument, scope: origin}
	}
	for _, parameter := range parameters {
		r.checkTypeConstraint(annotation, parameter, local.arguments[parameter.Name.Name], local)
	}
}

func (r *Result) checkTypeConstraint(node syntax.Node, parameter *syntax.TypeParameter, value typeMember, scope *scope) {
	if parameter.Constraint == nil || value.name == "" {
		return
	}
	actual := value.resolvedName(make(map[aliasReference]bool))
	constraint := scope.resolveType(parameter.Constraint.Name)
	if actual == "unknown" || actual == "never" || !primitiveAssignmentType(actual) {
		return
	}
	base, _ := typeReference(parameter.Constraint.Name)
	class, _ := scope.classType(base)
	interfaceConstraint := r.Interface(base) != nil
	if !primitiveAssignmentType(constraint) && class == nil && !interfaceConstraint {
		return
	}
	if r.expressionAssignableIn(nil, actual, constraint, value.scope, scope) {
		return
	}
	if primitive := primitiveType(actual); primitive != "" && assignable(primitive, constraint) {
		return
	}
	if interfaceConstraint {
		constraint = parameter.Constraint.Name
	}
	r.addIssue(node, CodeSemanticError, "Type argument '%s' does not satisfy constraint '%s' for type parameter '%s'",
		optionalTypeLabel(actual), optionalTypeLabel(constraint), parameter.Name.Name)
}
