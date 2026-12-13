package analysis

import (
	"cmp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

// ClassMember retains declaration-derived type information and completion order.
type ClassMember struct {
	Name     string
	Type     string
	Group    string
	Method   bool
	Operator string
}

func (r *Result) ClassMembers(receiver syntax.Node) []ClassMember {
	caller := r.lexicalScope(receiver.Location().Start.Offset)
	value := r.expressionType(receiver, caller)
	if element, _, array := arrayType(value.name); array {
		value.name = "Array<" + element + ">"
	}
	receiverClass, _ := typeReference(value.name)
	static := false
	if name, ok := receiver.(*syntax.Identifier); ok {
		binding := r.Bindings[name]
		static = binding != nil && binding.Kind == "class"
	}

	var members []ClassMember
	seenClasses := make(map[string]bool)
	seenNames := make(map[string]bool)
	add := func(name string, binding *Binding, group string) {
		if !seenNames[name] {
			members = append(members, r.classCompletionMember(name, binding, group, value))
			seenNames[name] = true
		}
	}
	for name := receiverClass; name != "" && !seenClasses[name]; {
		info := r.classes[name]
		if info.Declaration == nil {
			break
		}
		seenClasses[name] = true
		propertyGroup, fieldGroup := "2", "2"
		if name == receiverClass {
			propertyGroup, fieldGroup = "0", "1"
		}
		if !static {
			for _, parameter := range info.Declaration.PrimaryParameters {
				if parameter.DeclarationKind == "val" || parameter.DeclarationKind == "var" {
					add(parameter.Name.Name, info.Members[parameter.Name.Name], propertyGroup)
				}
			}
			for _, declaration := range info.Declaration.Members {
				method, ok := declaration.(*syntax.Method)
				if !ok || method.Name.Name != "constructor" {
					continue
				}
				for _, parameter := range method.Parameters {
					if parameter.AccessModifier != "" || parameter.Readonly {
						if id, ok := parameter.Name.(*syntax.Identifier); ok {
							add(id.Name, info.Members[id.Name], propertyGroup)
						}
					}
				}
			}
			add("constructor", nil, "2")
		}
		for _, node := range info.Declaration.Members {
			switch member := node.(type) {
			case *syntax.Field:
				if member.Static == static {
					add(member.Name.Name, info.Members[member.Name.Name], fieldGroup)
				}
			case *syntax.Method:
				if member.Static == static && member.Name.Name != "constructor" {
					add(member.Name.Name, info.Members[member.Name.Name], "2")
				}
			}
		}
		name = info.Parent
	}
	return members
}

func (r *Result) classCompletionMember(name string, binding *Binding, group string, receiver typeMember) ClassMember {
	member := ClassMember{Name: name, Group: group, Type: "Function"}
	if binding == nil {
		return member
	}
	origin := binding.declaredIn
	if binding.methodOwner != nil && origin != nil {
		origin = classInstanceScope(receiver, binding.methodOwner, origin)
	}
	specialize := func(value string) string {
		if origin != nil {
			value = origin.substituteArguments(value, make(map[aliasReference]bool))
		}
		return value
	}
	value := binding.Type
	if method, ok := binding.Declaration.(*syntax.Method); ok {
		if inferred := r.methodResults[method]; inferred != "" {
			value = inferred
		}
		if method.Accessor == "" {
			if method.ReturnType == nil && !method.Generator {
				value = callableResult("void", method.Async || method.Sync, false)
			}
			member.Method, member.Operator = true, method.Operator
			parameters := make([]string, 0, len(method.Parameters))
			for _, parameter := range method.Parameters {
				parameters = append(parameters, bindingNameText(parameter.Name)+": "+specialize(typeName(parameter.TypeAnnotation, "unknown")))
			}
			member.Type = "(" + strings.Join(parameters, ", ") + ") => " + specialize(value)
			return member
		}
	}
	member.Type = specialize(value)
	return member
}

// ExtensionMembers returns the declared extension members visible on a receiver.
func (r *Result) ExtensionMembers(receiver syntax.Node) []Extension {
	name := extensionReceiverBase(r.TextualType(receiver))
	if name == "" {
		return nil
	}
	families := make(map[string]bool)
	for current := name; current != "" && !families[current]; current = r.classes[current].Parent {
		families[current] = true
	}
	box := primitiveBox(name)
	var members []Extension
	for _, overloads := range r.extensions {
		for _, member := range overloads {
			if member.Declaration != nil && !member.Instance && !strings.HasPrefix(member.Name, "operator") &&
				(families[member.Receiver] || box != "" && primitiveBox(member.Receiver) == box || member.Generic) {
				members = append(members, member)
			}
		}
	}
	slices.SortFunc(members, func(left, right Extension) int {
		return cmp.Or(cmp.Compare(strings.ToLower(left.Name), strings.ToLower(right.Name)),
			cmp.Compare(left.Declaration.Location().Start.Offset, right.Declaration.Location().Start.Offset))
	})
	return members
}

func (r *Result) CompletionEnum(receiver syntax.Node) *syntax.Enum {
	name, namespace := strings.CutPrefix(r.TextualType(receiver), "enum:")
	if namespace {
		return r.Enums[name]
	}
	return nil
}

type NamespaceMember struct {
	Name string
	Kind string
}

func (r *Result) CompletionNamespaceMembers(receiver syntax.Node) []NamespaceMember {
	root, path := importedCalleeName(receiver)
	binding := r.Bindings[root]
	if binding == nil || binding.Kind != "namespace" {
		return nil
	}
	if strings.Contains(path, ".") {
		if scope, name := binding.declaredIn.namespaceMember(path); scope != nil {
			binding = scope.names[name]
		}
	}
	if binding == nil {
		return nil
	}
	namespace, ok := binding.Declaration.(*syntax.Namespace)
	if !ok {
		return nil
	}
	result := make([]NamespaceMember, 0)
	for _, statement := range namespace.Body.Body {
		entry, explicit := statement.(*syntax.Export)
		if !explicit {
			continue
		}
		var kind string
		switch entry.Declaration.(type) {
		case *syntax.Variable:
			kind = "variable"
		case *syntax.Function:
			kind = "function"
		case *syntax.Class:
			kind = "class"
		case *syntax.Namespace:
			kind = "namespace"
		}
		if kind != "" {
			for _, name := range declarationNames(entry.Declaration) {
				result = append(result, NamespaceMember{name.Name, kind})
			}
		}
		if entry.Specifiers != nil {
			for _, specifier := range *entry.Specifiers {
				result = append(result, NamespaceMember{specifier.Exported.Name, "export"})
			}
		}
	}
	return result
}
