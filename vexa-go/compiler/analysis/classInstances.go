package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) inferConstructedType(node, callee syntax.Node, values []syntax.Node, explicit []*syntax.Identifier, caller *scope, expected typeMember, fallback string) string {
	name, identifier := callee.(*syntax.Identifier)
	binding := r.Bindings[name]
	if !identifier || binding == nil || binding.Kind != "class" || binding.constructor != nil {
		return fallback
	}
	class, origin := caller.classType(name.Name)
	if class == nil || len(class.TypeParameters) == 0 {
		return fallback
	}
	expected = expected.comparisonType()
	expectedBase, expectedArguments := typeReference(expected.name)
	expectedClass, _ := expected.scope.classType(expectedBase)
	arguments := make(map[string]typeMember, len(class.TypeParameters))
	seen := make(map[aliasReference]bool)
	for i, parameter := range class.TypeParameters {
		var provided typeMember
		if i < len(explicit) {
			provided = caller.scopedArgument(explicit[i].Name, seen)
		} else if class == expectedClass && i < len(expectedArguments) {
			provided = expected.scope.scopedArgument(expectedArguments[i], seen)
		}
		arguments[parameter.Name.Name] = provided
	}
	parameters, known := classConstructorParameters(class)
	if selected := r.selectedConstructors[callee]; selected != nil {
		parameters, known = selected.Parameters, true
	}
	if known {
		for i, value := range values {
			if parameter := callParameter(parameters, value, i); parameter != nil && parameter.TypeAnnotation != nil {
				inferCallParameter(parameter.TypeAnnotation.Name, r.inferenceType(value, caller), arguments, origin)
			}
		}
	}
	types := make([]string, len(class.TypeParameters))
	for i, parameter := range class.TypeParameters {
		typeArgument := arguments[parameter.Name.Name]
		switch {
		case typeArgument.name != "":
			types[i] = typeArgument.resolvedName(seen)
		case parameter.DefaultType != nil:
			typeArgument = origin.scopedArgument(parameter.DefaultType.Name, seen)
			arguments[parameter.Name.Name] = typeArgument
			types[i] = typeArgument.resolvedName(seen)
			if types[i] == "object" && typeIdentifier(typeArgument.name) {
				types[i] = typeArgument.name
			}
		default:
			return fallback
		}
	}
	instance := origin.child()
	instance.arguments = arguments
	if known && !r.skipTypeChecks {
		location := callee
		if _, implicit := node.(*syntax.Call); implicit {
			location = node
		}
		r.validateCallArguments(values, location, parameters, instance, caller)
	}
	result := name.Name + "<" + strings.Join(types, ", ") + ">"
	r.typeMembers[node] = typeMember{name: result, scope: caller, instance: instance}
	return result
}

// A construction without supplied or inferred arguments can use the instance
// type declared by its initializer's variable.
func (r *Result) contextualClassInstance(initializer syntax.Node, declared string, origin *scope) string {
	base, arguments := typeReference(declared)
	if len(arguments) == 0 || r.Types[initializer] != base {
		return ""
	}
	var callee syntax.Node
	switch new := initializer.(type) {
	case *syntax.New:
		callee = new.Callee
	case *syntax.Call:
		if r.ImplicitConstructors[new] {
			callee = new.Callee
		}
	}
	name, identifier := callee.(*syntax.Identifier)
	if !identifier || name.Name != base {
		return ""
	}
	if class, _ := origin.classType(base); class == nil || len(class.TypeParameters) != len(arguments) {
		return ""
	}
	r.Types[initializer] = declared
	r.typeMembers[initializer] = typeMember{name: declared, scope: origin}
	return declared
}

func classInstanceScope(receiver typeMember, owner *syntax.Class, origin *scope) *scope {
	seen := make(map[*syntax.Class]bool)
	for receiver.scope != nil && receiver.name != "" {
		base, arguments := typeReference(receiver.name)
		class, declarationScope := receiver.scope.classType(base)
		if class == nil {
			receiver = receiver.comparisonType()
			base, arguments = typeReference(receiver.name)
			class, declarationScope = receiver.scope.classType(base)
		}
		if class == nil || seen[class] {
			break
		}
		seen[class] = true
		specialized := receiver.instance
		if specialized == nil {
			specialized = specializeClass(class, declarationScope, arguments, receiver.scope)
		}
		if class == owner {
			return specialized
		}
		if class.ExtendsType == nil {
			break
		}
		// Keep each inherited argument in its declaring scope. Rendering
		// a type here can move a package alias into a different file.
		parent := class.ExtendsType.Name
		receiver = typeMember{name: parent, scope: specialized}
	}
	return specializeClass(owner, origin, nil, origin)
}

func specializeClass(class *syntax.Class, origin *scope, arguments []string, caller *scope) *scope {
	if len(class.TypeParameters) == 0 {
		return origin
	}
	local := origin.child()
	local.arguments = make(map[string]typeMember, len(class.TypeParameters))
	seen := make(map[aliasReference]bool)
	for i, parameter := range class.TypeParameters {
		value := typeMember{name: "unknown", scope: origin}
		if i < len(arguments) {
			value = caller.scopedArgument(arguments[i], seen)
		} else if parameter.DefaultType != nil {
			value = origin.scopedArgument(parameter.DefaultType.Name, seen)
		}
		local.arguments[parameter.Name.Name] = value
	}
	return local
}

func (instance typeMember) classFieldsForAssignment(target *typeShape) (*typeShape, bool) {
	base, _ := typeReference(instance.name)
	class, origin := instance.scope.classType(base)
	if class == nil {
		return nil, false
	}
	shape := &typeShape{}
	seen := make(map[aliasReference]bool)
	for _, field := range target.fields {
		declaration, owner := declaredClassMember(class, origin, field.name)
		if declaration == nil {
			continue
		}
		visibility, static := classMemberAccess(declaration)
		if static || visibility == "private" || visibility == "protected" {
			continue
		}
		projected, known := instance.projectClassMember(declaration, owner, origin, seen)
		if !known {
			return nil, false
		}
		shape.fields = append(shape.fields, typeField{name: field.name, member: projected})
	}
	return shape, true
}

func (instance typeMember) classProjection(base, index string, seen map[aliasReference]bool) (typeMember, bool) {
	class, origin := instance.scope.classType(base)
	if class == nil {
		return typeMember{}, false
	}
	declaration, owner := declaredClassMember(class, origin, propertyKey(index))
	if declaration != nil {
		return instance.projectClassMember(declaration, owner, origin, seen)
	}
	if alias, ok := origin.aliases[class.Name.Name]; ok && alias.object != nil {
		instanceScope := classInstanceScope(instance, class, origin)
		return alias.interfaceMember(index, instanceScope, seen)
	}
	return typeMember{}, false
}

func (instance typeMember) projectClassMember(declaration syntax.Node, owner *syntax.Class, origin *scope, seen map[aliasReference]bool) (typeMember, bool) {
	origin = classInstanceScope(instance, owner, origin)
	var name, annotation *syntax.Identifier
	var displayName string
	switch node := declaration.(type) {
	case *syntax.Field:
		name, annotation = node.Name, node.TypeAnnotation
		if annotation == nil && node.Initializer != nil {
			if info := origin.classInfo(owner); info != nil {
				if binding := info.Members[name.Name]; binding != nil && binding.Declaration == node {
					return typeMember{name: binding.Type, scope: origin, declaration: declaration, declarationPath: origin.filePath()}, true
				}
			}
		}
	case *syntax.PrimaryParameter:
		name, annotation = node.Name, node.TypeAnnotation
	case *syntax.Parameter:
		name, _ = node.Name.(*syntax.Identifier)
		annotation = node.TypeAnnotation
	case *syntax.Method:
		name = node.Name
		switch node.Accessor {
		case "get":
			annotation = node.ReturnType
		case "set":
			if len(node.Parameters) > 0 {
				annotation = node.Parameters[0].TypeAnnotation
				if annotation != nil {
					displayName = annotation.Name
				}
			}
		default:
			return typeMember{name: "function", scope: origin, method: node, methodOwner: owner, declaration: declaration}, true
		}
	}
	if name == nil || annotation == nil {
		return typeMember{}, false
	}
	key := aliasReference{definition: declaration, arguments: instance.boundName(make(map[typeMember]string))}
	if key.active(seen) {
		return typeMember{name: "unknown", scope: origin}, true
	}
	seen[key] = true
	defer delete(seen, key)
	member := origin.scopedArgument(annotation.Name, seen)
	member.declaration = declaration
	member.declarationPath = origin.filePath()
	member.displayName = displayName
	field, fieldMember := declaration.(*syntax.Field)
	parameter, parameterMember := declaration.(*syntax.Parameter)
	if fieldMember && field.Optional || parameterMember && parameter.Optional {
		member.name = joinedTypeUnion([]string{member.name, "undefined"})
	}
	return member, true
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
	if binding := ctor.lookup(base); binding != nil && binding.Kind == "class" {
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
