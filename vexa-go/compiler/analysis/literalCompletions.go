package analysis

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) LiteralTypes(expression syntax.Node) []string {
	member := r.typeMembers[expression]
	if member.name == "" {
		member.name = r.Types[expression]
	}

	var names []string
	for _, alternative := range member.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		if _, ok := literalPrimitive(name); ok {
			names = append(names, name)
		}
	}
	return names
}

type ObjectValueChoice struct {
	Type string
	Enum *syntax.Enum
}

// ObjectValueChoices returns the finite values from a contextual field type.
func (r *Result) ObjectValueChoices(entry *syntax.ObjectEntry) ([]ObjectValueChoice, bool) {
	member := r.objectValueTypes[entry]
	if member.scope == nil {
		return nil, false
	}
	resolved := member.resolvedName(make(map[aliasReference]bool))
	var choices []ObjectValueChoice
	for _, candidate := range splitTypeList(resolved, '|') {
		if _, literal := literalPrimitive(candidate); literal {
			choice := ObjectValueChoice{Type: candidate}
			if !slices.Contains(choices, choice) {
				choices = append(choices, choice)
			}
		} else if declaration := enumChoice(member.scope, candidate); declaration != nil {
			choices = append(choices, ObjectValueChoice{Type: candidate, Enum: declaration})
		}
	}
	return choices, true
}

func enumChoice(origin *scope, name string) *syntax.Enum {
	if !typeIdentifier(name) {
		return nil
	}
	for owner := origin; owner != nil; owner = owner.parent {
		if value := owner.names[name]; value != nil {
			if declaration, ok := value.Declaration.(*syntax.Enum); ok {
				return declaration
			}
		}
		if declaration, ok := owner.importedType(name).Declaration.(*syntax.Enum); ok {
			return declaration
		}
	}
	return nil
}

type ObjectCompletionField struct {
	Name string
	Type string
}

// ObjectCompletionFields resolves contextual object properties in source order.
func (r *Result) ObjectCompletionFields(object *syntax.Object) ([]ObjectCompletionField, bool) {
	expected := r.objectTypes[object]
	if expected.scope == nil {
		return nil, false
	}
	base, arguments := typeReference(expected.name)
	renderOptional := expected.scope.lookupImport != nil
	switch base {
	case "Partial", "Readonly", "Required":
		if len(arguments) == 1 {
			expected.name = arguments[0]
			renderOptional = true
		}
	}
	shape, known := expected.record(make(map[aliasReference]bool))
	var indexed bool
	if !known {
		shape, indexed = expected.recordShape(make(map[aliasReference]bool), recordWithStringIndex)
		if !indexed {
			return nil, true
		}
	}
	fields := make([]ObjectCompletionField, 0, len(shape.fields))
	for _, field := range shape.fields {
		if strings.HasPrefix(field.name, "[") {
			continue
		}
		valueType := field.member.resolvedName(make(map[aliasReference]bool))
		if field.member.method != nil {
			valueType = fieldContractMember(field).label()
		}
		if renderOptional && field.optional && !nullishUnion(valueType) {
			valueType = optionalTypeLabel(valueType + " | undefined")
		}
		fields = append(fields, ObjectCompletionField{propertyKey(field.name), valueType})
	}
	if indexed || !renderOptional && !strings.HasPrefix(expected.name, "{") {
		slices.SortStableFunc(fields, func(a, b ObjectCompletionField) int { return cmp.Compare(a.Name, b.Name) })
	}
	return fields, true
}

func contextualPropertyType(label string) string {
	parts := splitTypeList(label, '|')
	if len(parts) > 2 && !slices.Contains(parts, "null") && slices.Contains(parts, "undefined") {
		return strings.Join(slices.DeleteFunc(parts, func(part string) bool { return part == "undefined" }), " | ")
	}
	return optionalTypeLabel(label)
}

// ContextualProperty resolves an object-literal key in its expected type.
func (r *Result) ContextualProperty(object *syntax.Object, name string) (string, string, syntax.Node) {
	expected := r.objectTypes[object]
	if expected.scope == nil {
		return "", "", nil
	}
	expected.name = nonNullableType(expected.name)
	if shape, known := expected.recordShape(make(map[aliasReference]bool), recordWithStringIndex); known {
		if field, exists := shape.field(name); exists {
			path, declaration := field.member.source()
			return contextualPropertyType(field.member.resolvedName(make(map[aliasReference]bool))), path, declaration
		}
	}
	if field, found := expected.at(strconv.Quote(name), make(map[aliasReference]bool)); found {
		path, declaration := field.source()
		return contextualPropertyType(field.resolvedName(make(map[aliasReference]bool))), path, declaration
	}
	base, arguments := typeReference(expected.name)
	if len(arguments) == 1 && (base == "Partial" || base == "Required" || base == "Readonly") {
		underlying := typeMember{name: arguments[0], scope: expected.scope}
		if field, found := underlying.at(strconv.Quote(name), make(map[aliasReference]bool)); found {
			path, declaration := field.source()
			return contextualPropertyType(field.resolvedName(make(map[aliasReference]bool))), path, declaration
		}
	}
	return "", "", nil
}
