package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// TypeAliasHoverText renders the resolved type using the alias declaration's scope.
func (r *Result) TypeAliasHoverText(name string, offset int) string {
	for current := r.lexicalScope(offset); current != nil; current = current.parent {
		if alias, ok := current.aliasAt(name); ok {
			if _, ok := alias.definition.(*syntax.TypeAlias); ok {
				return renderHoverType(typeMember{name: alias.target, scope: alias.scope}, 0, 0)
			}
			break
		}
	}
	return ""
}

// HoverType keeps the declaring scope when analysis has reduced an interface
// to object. A more precise type at the use site still takes precedence.
func (b *Binding) HoverType(inferred string) string {
	if inferred != b.Type || b.unresolvedType {
		return inferred
	}
	switch node := b.Declaration.(type) {
	case *syntax.Function:
		if node.ReturnType != nil {
			result := renderHoverType(typeMember{name: node.ReturnType.Name, scope: b.declaredIn}, 0, 0)
			return callableResult(result, node.Async || node.Sync, node.Generator)
		}
	case *syntax.Variable:
		if node.TypeAnnotation != nil && b.member.scope != nil {
			return renderHoverType(b.member, 0, 0)
		}
	case *syntax.Parameter:
		if node.TypeAnnotation != nil && b.member.scope != nil {
			return renderHoverType(b.member, 0, 0)
		}
	}
	return inferred
}

func renderHoverType(member typeMember, indent, depth int) string {
	if depth >= 64 {
		return member.name
	}
	for _, operator := range []rune{'|', '&'} {
		if parts := splitTypeList(member.name, operator); len(parts) > 1 {
			for i, part := range parts {
				parts[i] = renderHoverType(typeMember{name: part, scope: member.scope}, indent, depth+1)
			}
			return strings.Join(parts, " "+string(operator)+" ")
		}
	}
	if element, readonly, ok := arrayType(member.name); ok {
		return arrayTypeName(renderHoverType(typeMember{name: element, scope: member.scope}, indent, depth+1), readonly)
	}
	shape := member.shape
	if shape == nil {
		shape, _ = objectShape(member.name, member.scope)
	}
	if shape == nil {
		if argument, ok := member.scope.typeParameter(member.name); ok && argument != member {
			return renderHoverType(argument, indent, depth+1)
		}
		if record, ok := recordTypeOf(member); ok {
			return renderHoverType(typeMember{name: record.display(), scope: member.scope}, indent, depth+1)
		}
		base, arguments := typeReference(member.name)
		alias := member.declarationAlias()
		if alias.object != nil || len(arguments) != 0 && alias.definition == nil {
			return renderHoverTypeArguments(base, arguments, member.scope, indent, depth)
		}
		if typeIdentifier(alias.target) && len(alias.parameters) == 0 {
			return renderHoverType(typeMember{name: alias.target, scope: alias.scope}, indent, depth+1)
		}
		if resolved := member.resolvedName(make(map[aliasReference]bool)); resolved != member.name && resolved != "" {
			return renderHoverType(typeMember{name: resolved, scope: member.scope}, indent, depth+1)
		}
		return renderHoverTypeArguments(base, arguments, member.scope, indent, depth)
	}
	if len(shape.fields) == 0 {
		return "object"
	}
	var text strings.Builder
	text.WriteString("{\n")
	for _, field := range shape.fields {
		text.WriteString(strings.Repeat("  ", indent+1))
		name := field.name
		switch name {
		case "[string]", "[number]", "[symbol]":
			name = "[key: " + name[1:]
		}
		if name != "" && name[0] != '[' {
			if value, optional := strings.CutSuffix(field.member.name, "?"); optional && typeIdentifier(value) {
				field.member.name = value
				field.optional = true
			}
			if field.optional {
				name += "?"
			}
		}
		text.WriteString(name + ": ")
		text.WriteString(renderHoverType(field.member, indent+1, depth+1))
		text.WriteString(";\n")
	}
	text.WriteString(strings.Repeat("  ", indent) + "}")
	return text.String()
}

func renderHoverTypeArguments(base string, arguments []string, origin *scope, indent, depth int) string {
	if len(arguments) == 0 {
		return base
	}
	for i, argument := range arguments {
		arguments[i] = renderHoverType(typeMember{name: argument, scope: origin}, indent, depth+1)
	}
	return base + "<" + strings.Join(arguments, ", ") + ">"
}

// TypeQueryHover identifies the value referenced by a typeof annotation.
func (r *Result) TypeQueryHover(name string, offset int) (*Binding, string) {
	origin := r.lexicalScope(offset)
	if origin == nil {
		return nil, ""
	}
	binding := origin.lookup(name)
	if binding == nil || binding.Name == nil {
		return nil, ""
	}
	function, _ := binding.Declaration.(*syntax.Function)
	if _, imported := binding.Declaration.(*syntax.Import); imported {
		for current := origin; current != nil; current = current.parent {
			item := current.importedType(name)
			if function, _ = item.Declaration.(*syntax.Function); function != nil {
				break
			}
			if variable := item.ValueDeclaration; variable != nil && variable.TypeAnnotation != nil {
				member := typeMember{name: variable.TypeAnnotation.Name, scope: current.importScope(item)}
				return binding, "variable " + name + ": " + renderHoverType(member, 0, 0)
			}
		}
	}
	if function != nil {
		parameters := make([]string, len(function.Parameters))
		for i, parameter := range function.Parameters {
			valueType := "any"
			if parameter.TypeAnnotation != nil {
				valueType = parameter.TypeAnnotation.Name
			}
			label := "parameter"
			if identifier, ok := parameter.Name.(*syntax.Identifier); ok {
				label = identifier.Name
			}
			parameters[i] = label + ": " + valueType
		}
		valueType := binding.Type
		if function.ReturnType != nil {
			valueType = function.ReturnType.Name
		}
		return binding, "function " + name + ": (" + strings.Join(parameters, ", ") + ") => " + valueType
	}
	member := origin.queryValueType(name)
	return binding, "variable " + name + ": " + renderHoverType(member, 0, 0)
}
