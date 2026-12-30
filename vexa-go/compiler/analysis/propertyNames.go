package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func propertyKey(text string) string {
	if key, err := strconv.Unquote(text); err == nil {
		return key
	}
	return text
}

func computedObjectKey(key syntax.Node, caller *scope) string {
	if comma, ok := key.(*syntax.Comma); ok && len(comma.Expressions) > 0 {
		return computedObjectKey(comma.Expressions[len(comma.Expressions)-1], caller)
	}
	if id, ok := key.(*syntax.Identifier); ok {
		binding := caller.lookup(id.Name)
		if binding == nil {
			return ""
		}
		decl, ok := binding.Declaration.(*syntax.Variable)
		if !ok || decl.Name != binding.Name || (decl.DeclarationKind != "const" && decl.DeclarationKind != "val") {
			return ""
		}
		key = decl.Initializer
	}
	if assertion, ok := key.(*syntax.Assertion); ok && typeName(assertion.TypeAnnotation, "") == "const" {
		key = assertion.Expression
	}
	if number, ok := numberLiteralValue(key); ok {
		return strconv.FormatFloat(number, 'f', -1, 64)
	}
	if literal, ok := key.(*syntax.Literal); ok {
		return objectPropertyName(literal)
	}
	return ""
}

func objectPropertyName(key syntax.Node) string {
	switch name := key.(type) {
	case *syntax.Identifier:
		return name.Name
	case *syntax.Literal:
		if text, ok := name.Value.(lexer.Text); ok {
			quoted, _ := text.MarshalJSON()
			return string(quoted)
		}
	}
	return ""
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

func classMemberAccess(declaration syntax.Node) (access string, static bool) {
	var name string
	switch declaration := declaration.(type) {
	case *syntax.PrimaryParameter:
		access = declaration.AccessModifier
	case *syntax.Parameter:
		access = declaration.AccessModifier
	case *syntax.Field:
		name, access, static = declaration.Name.Name, declaration.AccessModifier, declaration.Static
	case *syntax.Method:
		name, access, static = declaration.Name.Name, declaration.AccessModifier, declaration.Static
	}
	if strings.HasPrefix(name, "#") {
		access = "private"
	}
	return access, static
}
