package jsemit

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ffiStructField struct {
	source       syntax.Node
	name         string
	typeName     string
	constructor  bool
	defaultValue syntax.Node
}

func (e *emitter) prepareForeignStructs(program *syntax.Program) {
	for _, statement := range program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if class, ok := statement.(*syntax.Class); ok && syntax.FindAnnotation(class, "FFIStruct") != nil {
			if e.foreignStructs == nil {
				e.foreignStructs = make(map[string]bool)
			}
			e.foreignStructs[class.Name.Name] = true
		}
	}
}

func ffiInteger(node syntax.Node, name string, fallback int) (int, bool) {
	annotation := syntax.FindAnnotation(node, name)
	if annotation == nil || len(annotation.Args) == 0 {
		return fallback, true
	}
	literal, ok := annotation.Args[0].(*syntax.Literal)
	if !ok || literal.Kind != syntax.IntLiteral {
		return fallback, true
	}
	value, ok := literal.Value.(float64)
	if !ok || math.Trunc(value) != value || value >= float64(math.MaxInt) || value < float64(math.MinInt) {
		return 0, false
	}
	return int(value), true
}

func ffiPowerOfTwo(value int) bool {
	return value > 0 && value&(value-1) == 0
}

func ffiDefaultFieldSize(typeName string) int {
	switch typeName {
	case "boolean":
		return 1
	case "int":
		return 4
	case "long", "number":
		return 8
	}
	return 0
}

func ffiDataViewType(typeName string, size int) string {
	switch typeName {
	case "boolean":
		if size == 1 {
			return "Uint8"
		}
	case "int":
		switch size {
		case 1, 2, 4:
			return "Int" + strconv.Itoa(size*8)
		}
	case "long":
		if size == 8 {
			return "BigInt64"
		}
	case "number":
		switch size {
		case 4, 8:
			return "Float" + strconv.Itoa(size*8)
		}
	}
	return ""
}

func ffiStructFields(class *syntax.Class) ([]ffiStructField, error) {
	fields := make([]ffiStructField, 0, len(class.PrimaryParameters)+len(class.Members))
	for _, parameter := range class.PrimaryParameters {
		fields = append(fields, ffiStructField{
			source: parameter, name: parameter.Name.Name, typeName: annotationTypeName(parameter.TypeAnnotation, ""),
			constructor: true, defaultValue: parameter.DefaultValue,
		})
	}
	for _, member := range class.Members {
		field, ok := member.(*syntax.Field)
		if !ok || field.Static {
			continue
		}
		if field.Computed {
			return nil, errors.New("@FFIStruct does not support computed fields")
		}
		if field.Initializer != nil {
			return nil, fmt.Errorf("@FFIStruct field '%s' cannot have an initializer", field.Name.Name)
		}
		fields = append(fields, ffiStructField{source: field, name: field.Name.Name, typeName: annotationTypeName(field.TypeAnnotation, "")})
	}
	return fields, nil
}

func (e emitter) foreignStruct(class *syntax.Class) (string, error) {
	size, valid := ffiInteger(class, "FFIStruct", 0)
	if !valid || size <= 0 {
		return "", errors.New("@FFIStruct size must be a positive integer")
	}
	alignment, valid := ffiInteger(class, "FFIAlign", 1)
	if !valid || !ffiPowerOfTwo(alignment) {
		return "", errors.New("@FFIAlign must be a positive power of two")
	}
	if size%alignment != 0 {
		return "", errors.New("@FFIStruct size must be a multiple of its @FFIAlign value")
	}
	fields, err := ffiStructFields(class)
	if err != nil {
		return "", err
	}
	seen := make(map[string]bool, len(fields))
	cursor := 0
	var parameters, assignments, accessors []string
	for _, field := range fields {
		if seen[field.name] {
			return "", fmt.Errorf("@FFIStruct field '%s' is declared more than once", field.name)
		}
		seen[field.name] = true
		fieldSize, valid := ffiInteger(field.source, "FFISize", ffiDefaultFieldSize(field.typeName))
		if !valid || fieldSize <= 0 {
			return "", fmt.Errorf("@FFIStruct field '%s' requires a supported type or @FFISize", field.name)
		}
		fieldAlignment, valid := ffiInteger(field.source, "FFIAlign", min(fieldSize, alignment))
		if !valid || !ffiPowerOfTwo(fieldAlignment) || fieldAlignment > alignment {
			return "", fmt.Errorf("@FFIAlign on field '%s' must be a positive power of two no greater than the struct alignment", field.name)
		}
		next := cursor
		if remainder := next % fieldAlignment; remainder != 0 {
			next += fieldAlignment - remainder
		}
		offset, valid := ffiInteger(field.source, "FFIOffset", next)
		if !valid || offset < 0 || offset%fieldAlignment != 0 || offset > size-fieldSize {
			return "", fmt.Errorf("@FFIStruct field '%s' is outside its %d-byte layout", field.name, size)
		}
		mapping := ffiDataViewType(field.typeName, fieldSize)
		if mapping == "" {
			return "", fmt.Errorf("@FFIStruct cannot map '%s' with size %d", field.typeName, fieldSize)
		}
		cursor = max(cursor, offset+fieldSize)
		if field.constructor {
			parameter := field.name
			if field.defaultValue != nil {
				parameter += " = " + e.expression(field.defaultValue, 0)
			}
			parameters = append(parameters, parameter)
			assignments = append(assignments, "this."+field.name+" = "+field.name+";")
		}
		accessors = append(accessors, ffiFieldAccessors(field, mapping, offset, fieldSize)...)
	}
	name := annotatedName(class, class.Name.Name)
	constructor := fmt.Sprintf("constructor(%s) { this.buffer = new ArrayBuffer(%d); this.__vexaView = new DataView(this.buffer);", strings.Join(parameters, ", "), size)
	if len(assignments) > 0 {
		constructor += " " + strings.Join(assignments, " ")
	}
	lines := []string{"class " + name + " {", fmt.Sprintf("static byteLength = %d;", size), constructor + " }"}
	lines = append(lines, accessors...)
	lines = append(lines, "}")
	return strings.Join(lines, "\n"), nil
}

func ffiFieldAccessors(field ffiStructField, mapping string, offset, size int) []string {
	endian := ""
	if size > 1 {
		endian = ", true"
	}
	read := fmt.Sprintf("this.__vexaView.get%s(%d%s)", mapping, offset, endian)
	write := "value"
	switch field.typeName {
	case "boolean":
		read += " !== 0"
		write = "(value ? 1 : 0)"
	case "long":
		write = "BigInt(value)"
	}
	return []string{
		"get " + field.name + "() { return " + read + "; }",
		fmt.Sprintf("set %s(value) { this.__vexaView.set%s(%d, %s%s); }", field.name, mapping, offset, write, endian),
	}
}
