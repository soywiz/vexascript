package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type recordType struct {
	keys  []string
	value typeMember
	open  bool
}

type recordComparison struct {
	source, target typeMember
}

func recordTypeOf(member typeMember) (recordType, bool) {
	if body, object := strings.CutPrefix(member.name, "{"); object && strings.HasPrefix(strings.TrimSpace(body), "[") {
		if shape, found := objectShape(member.name, member.scope); found && len(shape.fields) == 1 {
			field := shape.fields[0]
			if index, bracketed := strings.CutPrefix(strings.TrimSuffix(field.name, "]"), "["); bracketed {
				_, key, named := strings.Cut(index, ":")
				if index == "string" || named && strings.TrimSpace(key) == "string" {
					return recordType{value: field.readType(), open: true}, true
				}
			}
		}
	}
	base, arguments := typeReference(member.name)
	if base == "Readonly" && len(arguments) == 1 {
		base, arguments = typeReference(arguments[0])
	}
	if base != "Record" || len(arguments) != 2 {
		return recordType{}, false
	}
	value := typeMember{name: arguments[1], scope: member.scope}
	if arguments[0] == "string" {
		return recordType{value: value, open: true}, true
	}
	keys := splitTypeList(unparenthesizedType(arguments[0]), '|')
	for i, key := range keys {
		if _, err := strconv.Unquote(key); err != nil {
			return recordType{}, false
		}
		keys[i] = propertyKey(key)
	}
	return recordType{keys: keys, value: value}, true
}

func (record recordType) display() string {
	value := record.value.name
	if nested, known := recordTypeOf(record.value); known {
		value = nested.display()
	}
	if record.open {
		return "{ [string]: " + value + " }"
	}
	fields := make([]string, len(record.keys))
	for i, key := range record.keys {
		fields[i] = key + ": " + value
	}
	return "{ " + strings.Join(fields, ", ") + " }"
}

func (r *Result) assignableToRecord(source, targetMember typeMember, target recordType, records map[recordComparison]bool) bool {
	if records == nil {
		records = make(map[recordComparison]bool)
	}
	comparison := recordComparison{source, targetMember}
	if records[comparison] {
		return true
	}
	records[comparison] = true
	defer delete(records, comparison)
	if sourceRecord, ok := recordTypeOf(source); ok && sourceRecord.open {
		return target.open && r.recordValueAssignable(sourceRecord.value, target.value, records)
	}
	shape, known := source.record(make(map[aliasReference]bool))
	if !known {
		for _, part := range splitTypeList(source.name, '&') {
			if field, ok := recordTypeOf(typeMember{name: part, scope: source.scope}); target.open && ok &&
				field.open && r.recordValueAssignable(field.value, target.value, records) {
				return true
			}
		}
		return false
	}
	if !target.open {
		for _, key := range target.keys {
			field, exists := shape.at(strconv.Quote(key))
			if !exists || !r.recordValueAssignable(field, target.value, records) {
				return false
			}
		}
		return true
	}
	for _, field := range shape.fields {
		if !r.recordValueAssignable(field.member, target.value, records) {
			return false
		}
	}
	return true
}

func (r *Result) recordValueAssignable(source, target typeMember, records map[recordComparison]bool) bool {
	source = source.comparisonType()
	if source.shape != nil {
		if structural, known := closedAssignmentShape(target); known {
			return r.assignableObjectFields(source.shape, structural, records)
		}
	}
	target = target.comparisonType()
	if source.shape != nil {
		if record, known := recordTypeOf(target); known {
			return r.assignableToRecord(source, target, record, records)
		}
		if alternatives := splitTypeList(target.name, '|'); len(alternatives) > 1 {
			for _, alternative := range alternatives {
				if r.recordValueAssignable(source, typeMember{name: alternative, scope: target.scope}, records) {
					return true
				}
			}
			return false
		}
	}
	return r.expressionAssignableGuarded(nil, source.name, target.name, source.scope, target.scope, records)
}

func closedAssignmentShape(target typeMember) (*typeShape, bool) {
	if declaration, origin := resolveInterfaceContract(target.name, target.scope); declaration != nil && origin.global {
		return target.record(make(map[aliasReference]bool))
	}
	if len(splitTypeList(target.name, '&')) > 1 {
		return target.record(make(map[aliasReference]bool))
	}
	target = target.comparisonType()
	if strings.HasPrefix(target.name, "{") {
		return target.record(make(map[aliasReference]bool))
	}
	return nil, false
}

func structuralAssignmentDiagnostic(member typeMember) string {
	shape, known := objectShape(member.name, member.scope)
	if member.shape != nil {
		shape, known = member.shape, true
	}
	if !known {
		return optionalTypeLabel(member.resolvedName(make(map[aliasReference]bool)))
	}
	if len(shape.fields) == 0 {
		return "{}"
	}
	fields := make([]string, 0, len(shape.fields))
	for _, field := range shape.fields {
		name := structuralAssignmentDiagnostic(field.member)
		if field.optional {
			name = optionalTypeLabel(name + " | undefined")
		}
		fields = append(fields, field.name+": "+name)
	}
	return "{ " + strings.Join(fields, ", ") + " }"
}

func (r *Result) recordDiagnosticLabels(expression syntax.Node, actual, expected string, target *scope) (string, string) {
	record, ok := recordTypeOf(typeMember{name: expected, scope: target})
	var interfaceName string
	base, arguments := typeReference(expected)
	if _, _, inline := inlineImportType(base); inline && target != nil {
		if declaration, found := target.importedType(base).Declaration.(*syntax.Interface); found {
			interfaceName = declaration.Name.Name
			if len(arguments) > 0 {
				interfaceName += "<" + strings.Join(arguments, ", ") + ">"
			}
		}
	}
	if !ok && interfaceName == "" {
		return actual, expected
	}
	member := r.typeMembers[expression]
	if member.shape != nil && len(member.shape.fields) != 0 {
		actual = member.shape.render(func(field typeMember) string { return field.resolvedName(make(map[aliasReference]bool)) })
	} else if source, ok := recordTypeOf(member.comparisonType()); ok {
		actual = source.display()
	}
	if interfaceName != "" {
		return actual, interfaceName
	}
	return actual, record.display()
}
