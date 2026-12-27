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
	static := false
	if name, ok := receiver.(*syntax.Identifier); ok {
		binding := r.Bindings[name]
		static = binding != nil && binding.Kind == "class"
	}

	if !static {
		alternatives := value.unionAlternatives(make(map[aliasReference]bool))
		if len(alternatives) > 1 {
			var common []ClassMember
			for _, branch := range alternatives {
				if branch.name == "null" || branch.name == "undefined" {
					continue
				}
				visible := r.classMembersForType(branch, false)
				if common == nil {
					common = visible
				} else {
					shared := make(map[string]bool, len(visible))
					for _, member := range visible {
						shared[member.Name] = true
					}
					common = slices.DeleteFunc(common, func(member ClassMember) bool { return !shared[member.Name] })
				}
				if len(common) == 0 {
					return nil
				}
			}
			return slices.DeleteFunc(common, func(member ClassMember) bool { return member.Name == "constructor" })
		}
	}
	return r.classMembersForType(value, static)
}

func (r *Result) classMembersForType(value typeMember, static bool) []ClassMember {
	receiverClass, _ := typeReference(value.name)
	var members []ClassMember
	seenClasses := make(map[*syntax.Class]bool)
	seenNames := make(map[string]bool)
	add := func(member ClassMember) {
		if !seenNames[member.Name] {
			members = append(members, member)
			seenNames[member.Name] = true
		}
	}
	current := value.scope
	for name := receiverClass; name != ""; {
		info := r.classes[name]
		class, origin := current.classType(name)
		if class == nil {
			class, origin = info.Declaration, current
		}
		if class == nil || seenClasses[class] {
			break
		}
		seenClasses[class] = true
		addDeclaration := func(name string, declaration syntax.Node, group string) {
			binding := info.Members[name]
			if info.Declaration != class || binding == nil {
				binding = completionMemberBinding(declaration, class, origin)
			}
			add(r.classCompletionMember(name, binding, group, value))
		}
		propertyGroup, fieldGroup := "2", "2"
		if name == receiverClass {
			propertyGroup, fieldGroup = "0", "1"
		}
		if !static {
			for _, parameter := range class.PrimaryParameters {
				if parameter.DeclarationKind == "val" || parameter.DeclarationKind == "var" {
					addDeclaration(parameter.Name.Name, parameter, propertyGroup)
				}
			}
			for _, declaration := range class.Members {
				method, ok := declaration.(*syntax.Method)
				if !ok || method.Name.Name != "constructor" {
					continue
				}
				for _, parameter := range method.Parameters {
					if parameter.AccessModifier != "" || parameter.Readonly {
						if id, ok := parameter.Name.(*syntax.Identifier); ok {
							addDeclaration(id.Name, parameter, propertyGroup)
						}
					}
				}
			}
			add(ClassMember{Name: "constructor", Type: "Function", Group: "2"})
		}
		for _, node := range class.Members {
			switch member := node.(type) {
			case *syntax.Field:
				if member.Static == static {
					addDeclaration(member.Name.Name, member, fieldGroup)
				}
			case *syntax.Method:
				if member.Static == static && member.Name.Name != "constructor" {
					addDeclaration(member.Name.Name, member, "2")
				}
			}
		}
		if !static && origin != nil {
			if alias, ok := origin.aliasAt(name); ok && alias.object != nil {
				if shape, known := interfaceShape(alias.object, alias.scope, make(map[aliasReference]bool), false); known {
					for _, field := range shape.fields {
						contract := fieldContractMember(field)
						add(ClassMember{Name: propertyKey(field.name), Type: contract.label(), Method: contract.method, Group: "2"})
					}
				}
			}
		}
		name, current = origin.parentName(class), origin
	}
	return members
}

func completionMemberBinding(declaration syntax.Node, owner *syntax.Class, origin *scope) *Binding {
	binding := &Binding{Declaration: declaration, declaredIn: origin, methodOwner: owner}
	var annotation *syntax.Identifier
	switch node := declaration.(type) {
	case *syntax.Method:
		annotation = node.ReturnType
	case *syntax.Field:
		annotation = node.TypeAnnotation
	case *syntax.PrimaryParameter:
		annotation = node.TypeAnnotation
	case *syntax.Parameter:
		annotation = node.TypeAnnotation
	}
	binding.Type = typeName(annotation, "unknown")
	return binding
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
	if value == "any" {
		if declared := completionMemberBinding(binding.Declaration, binding.methodOwner, binding.declaredIn); declared.Type == "unknown" {
			value = "unknown"
		}
	}
	member.Type = specialize(value)
	return member
}

func (r *Result) extensionReceiverMatches(receiver syntax.Node, extension Extension) bool {
	name := extensionReceiverBase(r.receiverTypeWithArguments(receiver))
	if name == "" {
		return false
	}
	box := primitiveBox(name)
	if extension.Generic || box != "" && primitiveBox(extension.Receiver) == box {
		return true
	}
	for checked, current := 0, name; current != "" && checked <= len(r.classes); checked++ {
		if current == extension.Receiver {
			return true
		}
		current = r.classes[current].Parent
	}
	return false
}

// OffersExtension reports whether a declaration is eligible for member completion.
func (r *Result) OffersExtension(receiver syntax.Node, extension Extension) bool {
	return extension.Declaration != nil && !extension.Instance && !strings.HasPrefix(extension.Name, "operator") &&
		r.extensionReceiverMatches(receiver, extension)
}

// ExtensionMembers returns the declared extension members visible on a receiver.
func (r *Result) ExtensionMembers(receiver syntax.Node) []Extension {
	var members []Extension
	for _, overloads := range r.extensions {
		for _, member := range overloads {
			if r.OffersExtension(receiver, member) {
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
	if binding == nil {
		return nil
	}
	if _, imported := binding.Declaration.(*syntax.Import); imported {
		return r.completionImportedNamespace(path, receiver.Location().Start.Offset)
	}
	if binding.Kind != "namespace" {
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
	return completionNamespaceExports(namespace.Body.Body)
}

func (r *Result) completionImportedNamespace(path string, offset int) []NamespaceMember {
	for caller := r.lexicalScope(offset); caller != nil; caller = caller.parent {
		if item := caller.importedType(path); item.NamespaceProgram != nil {
			return completionNamespaceExports(item.NamespaceProgram.Body)
		}
	}
	return nil
}

func (r *Result) CompletionTypeNamespace(path string, offset int) []NamespaceMember {
	return r.completionImportedNamespace(path, offset)
}

func completionNamespaceExports(body []syntax.Node) []NamespaceMember {
	result := make([]NamespaceMember, 0)
	for _, statement := range body {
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
		case *syntax.TypeAlias, *syntax.Interface:
			kind = "type"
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

// RecordCompletionMembers also identifies interfaces in the receiver's
// declaration scope, including those returned by imported functions.
func (r *Result) RecordCompletionMembers(receiver syntax.Node) ([]RuntimeMember, bool) {
	caller := r.lexicalScope(receiver.Location().Start.Offset)
	if caller == nil {
		return nil, false
	}
	value := r.expressionType(receiver, caller)
	if value.scope == nil {
		return nil, false
	}
	shape, known := value.record(make(map[aliasReference]bool))
	if !known {
		return nil, false
	}
	var members []RuntimeMember
	for _, field := range shape.fields {
		if method, ok := field.member.method.(*syntax.InterfaceMethod); ok {
			members = append(members, interfaceMethodCompletion(method, false))
			continue
		}
		typ := field.readType()
		// Resolve indexed property types in their mapped key's scope before
		// rendering an inline object. Text substitution alone loses that scope.
		seen := make(map[aliasReference]bool)
		if strings.HasPrefix(typ.name, "{") && strings.Contains(typ.name, "[") {
			if properties, ok := typ.record(seen); ok {
				typ.shape = properties
			}
		}
		valueType := optionalTypeLabel(typ.resolvedName(seen))
		_, _, callable := functionTypeParts(valueType)
		members = append(members, RuntimeMember{Name: propertyKey(field.name), Type: valueType, Method: callable, Computed: !typeIdentifier(propertyKey(field.name))})
	}
	return members, value.isInterface()
}

func (value typeMember) isInterface() bool {
	base, _ := typeReference(value.name)
	for owner := value.scope; owner != nil; owner = owner.parent {
		if alias, found := owner.aliasAt(base); found {
			return alias.object != nil
		}
	}
	return false
}
