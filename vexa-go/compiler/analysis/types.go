package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type typeMember struct {
	declaration     syntax.Node
	declarationPath string
	name            string
	scope           *scope
	method          syntax.Node
	methodOwner     *syntax.Class
	shape           *typeShape
	instance        *scope
	displayName     string
	projection      *projectedUnion
}

type typeField struct {
	name     string
	member   typeMember
	optional bool
	readonly bool
}

type typeShape struct {
	fields           []typeField
	projectionSource string
}

func (shape *typeShape) render(renderMember func(typeMember) string) string {
	if len(shape.fields) == 0 {
		return "{}"
	}
	fields := make([]string, len(shape.fields))
	for index, field := range shape.fields {
		name := field.name
		if strings.HasPrefix(name, "\"") {
			if key := propertyKey(name); typeIdentifier(key) && (key[0] < '0' || key[0] > '9') {
				name = key
			}
		}
		if field.optional {
			name += "?"
		}
		fields[index] = name + ": " + renderMember(field.member)
	}
	return "{ " + strings.Join(fields, ", ") + " }"
}

func (member typeMember) resolvedName(seen map[aliasReference]bool) string {
	if member.shape != nil {
		return member.shape.render(func(field typeMember) string { return field.resolvedName(seen) })
	}
	return member.scope.resolveAlias(member.name, seen)
}

func (shape *typeShape) at(index string) (typeMember, bool) {
	if field, found := shape.field(index); found {
		return field.readType(), true
	}
	if _, err := strconv.Unquote(index); index == "string" || err == nil {
		if field, found := shape.field("[string]"); found {
			return field.readType(), true
		}
	}
	return typeMember{}, false
}

func (shape *typeShape) field(index string) (typeField, bool) {
	key := propertyKey(index)
	for i := len(shape.fields) - 1; i >= 0; i-- {
		field := shape.fields[i]
		if propertyKey(field.name) == key {
			return field, true
		}
	}
	return typeField{}, false
}

func (field typeField) readType() typeMember {
	member := field.member
	if field.optional {
		member.name += " | undefined"
	}
	return member
}

func literalType(node *syntax.Literal) string {
	switch node.Kind {
	case syntax.IntLiteral:
		if node.ExplicitInt {
			return "int"
		}
		return "number"
	case syntax.FloatLiteral:
		return "number"
	case syntax.StringLiteral:
		return "string"
	case syntax.BooleanLiteral:
		return "boolean"
	case syntax.CharacterLiteral:
		return "int"
	case syntax.BigIntLiteral:
		return "bigint"
	case syntax.LongLiteral:
		return "long"
	default:
		return "any"
	}
}

func arrayType(text string) (element string, readOnly, array bool) {
	element, array = strings.CutSuffix(text, "[]")
	if !array || arrayElementNeedsParens(element) {
		return "", false, false
	}
	element, readOnly = strings.CutPrefix(element, "readonly ")
	if element == "" {
		return "", false, false
	}
	return unparenthesizedType(element), readOnly, true
}

func arrayElementNeedsParens(element string) bool {
	return topLevelTypeIndex(element, "|") >= 0 || topLevelTypeIndex(element, "&") >= 0 ||
		topLevelTypeIndex(element, "=>") >= 0 || topLevelTypeIndex(element, " extends ") >= 0
}

func arrayTypeName(element string, readOnly bool) string {
	if arrayElementNeedsParens(element) {
		element = "(" + element + ")"
	}
	if readOnly {
		return "readonly " + element + "[]"
	}
	return element + "[]"
}
