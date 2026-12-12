package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

func isAssignmentTarget(node syntax.Node) bool {
	switch node.(type) {
	case *syntax.Identifier, *syntax.Member:
		return true
	default:
		return false
	}
}

func isUpdateTarget(node syntax.Node) bool {
	if member, ok := node.(*syntax.Member); ok {
		return !member.Optional && isUpdateTarget(member.Object)
	}
	_, identifier := node.(*syntax.Identifier)
	return identifier
}

func invalidUpdateType(name string) bool {
	for _, alternative := range splitTypeList(name, '|') {
		switch primitiveType(alternative) {
		case "int", "number", "long", "bigint", "unknown", "never", "":
		default:
			return true
		}
	}
	return false
}

func (r *Result) checkReadonlyWrite(target syntax.Node, scope *scope) bool {
	switch target := target.(type) {
	case *syntax.Identifier:
		if binding := r.Bindings[target]; binding != nil {
			if declaration, ok := binding.Declaration.(*syntax.Variable); ok && (declaration.DeclarationKind == "const" || declaration.DeclarationKind == "val") {
				r.addIssue(target, "MYL2009", "Cannot assign to '%s' because it is a constant", target.Name)
				return true
			}
		}
	case *syntax.Member:
		receiver := r.typeMembers[target.Object]
		if receiver.name == "" {
			receiver = typeMember{name: r.Types[target.Object], scope: scope}
		}
		if target.Computed && r.Types[target.Property] == "int" && readonlySequence(receiver) {
			r.addIssue(target.Property, "MYL2000", "Cannot assign through readonly index access")
			return true
		}
		if name := writePropertyName(target); name != "" && (r.readonlyClassProperty(receiver, name) || readonlyTypeProperty(receiver, name)) {
			r.addIssue(target.Property, "MYL2000", "Cannot assign to readonly member '%s'", name)
			return true
		}
	}
	return false
}

func writePropertyName(target *syntax.Member) string {
	if !target.Computed {
		if name, ok := target.Property.(*syntax.Identifier); ok {
			return name.Name
		}
	}
	if name, ok := target.Property.(*syntax.Literal); ok && name.Kind == syntax.StringLiteral {
		return name.Value.(lexer.Text).String()
	}
	return ""
}

func (r *Result) readonlyClassProperty(receiver typeMember, property string) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		base, _ := typeReference(alternative.name)
		if member := r.member(base, property); member != nil {
			if declaration, ok := member.Declaration.(*syntax.PrimaryParameter); ok &&
				(declaration.Readonly || declaration.DeclarationKind == "val" || declaration.DeclarationKind == "const") {
				return true
			}
		}
	}
	return false
}

func readonlyTypeProperty(receiver typeMember, property string) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		base, arguments := typeReference(name)
		if base == "Readonly" && len(arguments) == 1 {
			wrapped := typeMember{name: arguments[0], scope: alternative.scope}
			if _, present := wrapped.at(property, make(map[aliasReference]bool)); present {
				return true
			}
		}
		if shape, known := alternative.record(make(map[aliasReference]bool)); known {
			for _, field := range shape.fields {
				if field.readonly && propertyKey(field.name) == property {
					return true
				}
			}
		}
	}
	return false
}

func readonlySequence(receiver typeMember) bool {
	for _, alternative := range receiver.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		if _, readonly, array := arrayType(name); readonly && array {
			return true
		}
		base, _ := typeReference(name)
		if strings.HasPrefix(name, "readonly [") || base == "ReadonlyArray" {
			return true
		}
	}
	return false
}
