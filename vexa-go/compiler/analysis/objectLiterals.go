package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func staticObjectPropertyName(field *syntax.ObjectEntry, caller *scope) string {
	if field.Computed {
		return computedObjectKey(field.Key, caller)
	}
	if number, ok := numberLiteralValue(field.Key); ok {
		return strconv.FormatFloat(number, 'f', -1, 64)
	}
	return objectPropertyName(field.Key)
}

func objectLiteralForExpression(expression syntax.Node) *syntax.Object {
	if named, ok := expression.(*syntax.NamedArgument); ok {
		expression = named.Value
	}
	if arrow, ok := expression.(*syntax.Arrow); ok {
		return arrow.ContextualObjectLiteral
	}
	literal, _ := expression.(*syntax.Object)
	return literal
}

func (r *Result) unresolvedObjectShorthand(property syntax.Node) bool {
	field, ok := property.(*syntax.ObjectEntry)
	if !ok || !field.Shorthand {
		return false
	}
	id, ok := field.Value.(*syntax.Identifier)
	return ok && r.Bindings[id] == nil && r.Types[id] == "any"
}

func (r *Result) visitObjectLiteral(literal *syntax.Object, caller *scope, expected typeMember) string {
	if r.objectTypes != nil && expected.scope != nil {
		r.objectTypes[literal] = expected
	}
	onlyUnresolved := expected.scope != nil && len(literal.Properties) > 0
	var alternatives []*typeShape
	for _, property := range literal.Properties {
		entry, ok := property.(*syntax.ObjectEntry)
		if !ok || expected.scope == nil {
			onlyUnresolved = false
			r.expression(property, caller)
			continue
		}
		name := staticObjectPropertyName(entry, caller)
		var field typeMember
		var found bool
		if name != "" {
			field, found = expected.at(name, make(map[aliasReference]bool))
		}
		r.expressionInContext(entry, caller, false, field)
		if r.unresolvedObjectShorthand(entry) {
			continue
		}
		onlyUnresolved = false
		if r.skipTypeChecks || name == "" || found {
			continue
		}
		// A union lookup requires a common member. A literal key only needs
		// to occur in one alternative, and an open alternative accepts any key.
		if alternatives == nil {
			alternatives = expected.expectedObjectProperties()
		}
		if canReportUnknownObjectLiteralProperty(alternatives, name) {
			r.addIssue(entry.Key, CodeSemanticError, "Object literal property '%s' does not exist in type '%s'", propertyKey(name), expected.objectLiteralLabel())
		}
	}
	// An unresolved shorthand already reports the missing name. Do not compare
	// a provisional shape until at least one independent field is available.
	if onlyUnresolved {
		// Use the same error type as an unresolved identifier in expressionInContext.
		r.typeMembers[literal] = typeMember{name: "any", scope: caller}
		return "any"
	}
	if shape := r.inferObjectLiteralType(literal, caller, false); shape.scope != nil {
		r.typeMembers[literal] = shape
	}
	return "object"
}

// Mapped and conditional projections can supply keys for completion before
// their values are known. Compare imported arguments only when the interface
// and its source fields are available without reconstructing spread order.
func (member typeMember) canCheckImportedObject(object *syntax.Object, source *typeShape) bool {
	if declaration, _ := resolveInterfaceContract(member.name, member.scope); declaration == nil {
		return false
	}
	for _, property := range object.Properties {
		if _, spread := property.(*syntax.ObjectSpread); spread {
			return false
		}
	}
	for _, field := range source.fields {
		if field.member.name == "object" && field.member.shape == nil {
			return false
		}
	}
	return true
}

func (member typeMember) expectedObjectProperties() []*typeShape {
	branches := member.unionAlternatives(make(map[aliasReference]bool))
	shapes := make([]*typeShape, 0, len(branches))
	for _, option := range branches {
		if isNullishType(option.name) {
			continue
		}
		option.name = strings.TrimSuffix(option.name, "?")
		// A lowered interface may have lost its fields in an intersection.
		for _, part := range splitTypeList(option.name, '&') {
			if part == "object" && option.shape == nil {
				return []*typeShape{}
			}
		}
		shape, known := option.spreadFields()
		if !known {
			return []*typeShape{}
		}
		if len(shape.fields) == 0 {
			if declaration, _ := resolveInterfaceContract(option.name, option.scope); declaration == nil || len(declaration.Members) > 0 {
				return []*typeShape{}
			}
		}
		if _, open := shape.field("[string]"); open {
			return []*typeShape{}
		}
		shapes = append(shapes, shape)
	}
	return shapes
}

func canReportUnknownObjectLiteralProperty(shapes []*typeShape, name string) bool {
	for _, shape := range shapes {
		if _, exists := shape.field(name); exists {
			return false
		}
	}
	return len(shapes) > 0
}

func (member typeMember) objectLiteralLabel() string {
	if shape, mapped := member.scope.mappedShape(member.name, make(map[aliasReference]bool)); mapped {
		return structuralAssignmentDiagnostic(typeMember{shape: shape})
	}
	compared := member.comparisonType()
	if record, known := recordTypeOf(compared); known && !record.open {
		if shape, ok := compared.record(make(map[aliasReference]bool)); ok {
			return structuralAssignmentDiagnostic(typeMember{shape: shape})
		}
	}
	if strings.HasPrefix(compared.name, "{") {
		return structuralAssignmentDiagnostic(compared)
	}
	if branches := member.unionAlternatives(make(map[aliasReference]bool)); len(branches) > 1 {
		names := make([]string, len(branches))
		for index, option := range branches {
			names[index] = option.name
		}
		return strings.Join(names, " | ")
	}
	return member.name
}

func (r *Result) inferObjectLiteralType(argument *syntax.Object, caller *scope, preserveLiterals bool) typeMember {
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
			if shape := member.objectSpreadProperties(); shape != nil {
				fields = append(fields, shape.fields...)
				continue
			}
		}
		field, ok := property.(*syntax.ObjectEntry)
		if !ok {
			return r.expressionType(argument, caller)
		}
		key := staticObjectPropertyName(field, caller)
		if key == "" {
			return r.expressionType(argument, caller)
		}
		member := r.inferenceType(field.Value, caller)
		if preserveLiterals {
			member = r.inferConstType(field.Value, caller)
		}
		if r.unresolvedObjectShorthand(field) {
			member = typeMember{name: "unknown", scope: caller}
		} else if member.name == "" {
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
func (member typeMember) objectSpreadProperties() *typeShape {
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
