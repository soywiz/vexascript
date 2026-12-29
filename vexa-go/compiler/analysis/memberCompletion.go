package analysis

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
	// A mapped property can carry a scoped index such as C["cells"][K].
	// Look up the resulting class in the scope that defines its producer.
	if strings.HasSuffix(value.name, "]") {
		if projected, ok := value.scope.indexedTypeMember(value.name, make(map[aliasReference]bool)); ok {
			value = projected.comparisonType()
		}
	}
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
			var concreteBranches int
			var common []ClassMember
			labels := make(map[string][]string)
			for _, branch := range alternatives {
				if branch.name == "null" || branch.name == "undefined" {
					continue
				}
				concreteBranches++
				visible := r.classMembersForType(branch, false, caller)
				if len(visible) == 0 && value.projection != nil {
					if shape, ok := branch.recordShape(make(map[aliasReference]bool), recordForCompletion); ok {
						for _, field := range shape.fields {
							visible = append(visible, recordClassMember(field))
						}
					}
				}
				if common == nil {
					common = visible
				}
				shared := make(map[string]bool, len(visible))
				for _, member := range visible {
					shared[member.Name] = true
					if !slices.Contains(labels[member.Name], member.Type) {
						labels[member.Name] = append(labels[member.Name], member.Type)
					}
				}
				common = slices.DeleteFunc(common, func(member ClassMember) bool { return !shared[member.Name] })
				if len(common) == 0 {
					return nil
				}
			}
			// Optional access on a single class keeps its constructor and
			// declaration order, just like direct access.
			if concreteBranches == 1 {
				return common
			}
			// A field shared by a union has no single declaring class.
			for i := range common {
				common[i].Group = "2"
				types := labels[common[i].Name]
				if len(types) > 1 {
					if common[i].Method {
						for j, signature := range types {
							types[j] = "(" + signature + ")"
						}
					}
					common[i].Type = strings.Join(types, " | ")
				}
			}
			return slices.DeleteFunc(common, func(member ClassMember) bool { return member.Name == "constructor" })
		}
	}
	return r.classMembersForType(value, static, caller)
}

func (r *Result) classMembersForType(value typeMember, static bool, caller *scope) []ClassMember {
	receiverClass, arguments := typeReference(value.name)
	callerScope, instance := value.scope, value.instance
	var members []ClassMember
	seenClasses := make(map[*syntax.Class]bool)
	seenNames := make(map[string]bool)
	add := func(member ClassMember) {
		if !seenNames[member.Name] {
			members = append(members, member)
			seenNames[member.Name] = true
		}
	}
	names := make(map[typeMember]string)
	var interfaces mergedInterfaces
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
		// All declarations of this class share the same type arguments.
		// Only signatures from the same class form an overload set. An
		// override must continue to shadow its base class.
		var overloads map[string]int
		// Carry the symbolic arguments along the hierarchy once. Expanding
		// each parent through resolveType loses aliases and tuple labels.
		if instance == nil {
			instance = specializeClass(class, origin, arguments, callerScope)
		}
		if name != receiverClass && instance != nil && origin.isPackageDependency() {
			for _, arg := range instance.arguments {
				arg.inheritedArgumentLabel(names, 0)
			}
		}
		addDeclaration := func(name string, declaration syntax.Node, group string) {
			access, _ := classMemberAccess(declaration)
			if !caller.canAccessClassMember(class, access) {
				seenNames[name] = true
				return
			}
			binding := info.Members[name]
			if info.Declaration != class || binding == nil || class.Declared && binding.Declaration != declaration {
				binding = completionMemberBinding(declaration, class, origin)
			}
			item := r.classCompletionMember(name, binding, group, instance, names)
			if class.Declared && item.Method {
				if index, exists := overloads[name]; exists {
					members[index].Type += " | " + item.Type
					return
				}
				if !seenNames[name] {
					if overloads == nil {
						overloads = make(map[string]int)
					}
					overloads[name] = len(members)
				}
			}
			add(item)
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
		if !static {
			interfaces.include(class, origin, instance)
		}
		name, current = origin.parentName(class), origin
		_, arguments = typeReference(typeName(class.ExtendsType, ""))
		callerScope, instance = instance, nil
	}
	for field := range interfaces.fields {
		add(recordClassMember(field))
	}
	return members
}

// A merged interface supplements the whole class hierarchy. Real members
// of a base class must win even when the derived class has a merged interface.
type mergedInterfaces []typeAlias

func (interfaces *mergedInterfaces) include(class *syntax.Class, origin, instance *scope) {
	if origin == nil {
		return
	}
	alias, ok := origin.aliasAt(class.Name.Name)
	if !ok || alias.object == nil {
		return
	}
	// A merged interface shares the class's arguments, including its
	// defaults, but resolves its own members in its declaring module.
	if len(alias.parameters) != 0 && len(alias.parameters) == len(class.TypeParameters) {
		args := make([]string, len(class.TypeParameters))
		for i, parameter := range class.TypeParameters {
			args[i] = parameter.Name.Name
		}
		if specialized, ok := alias.specialize(instance, args, make(map[aliasReference]bool)); ok {
			alias.scope = specialized
		}
	}
	*interfaces = append(*interfaces, alias)
}

func (interfaces mergedInterfaces) fields(yield func(typeField) bool) {
	for _, alias := range interfaces {
		shape, known := interfaceShape(alias.object, alias.scope, make(map[aliasReference]bool), recordForCompletion)
		if !known {
			continue
		}
		for _, field := range shape.fields {
			if !yield(field) {
				return
			}
		}
	}
}

func recordClassMember(field typeField) ClassMember {
	contract := fieldContractMember(field)
	label := contract.label()
	if _, path, ok := inlineImportType(label); ok && len(path) > 0 {
		label = strings.Join(path, ".")
	}
	return ClassMember{Name: propertyKey(field.name), Type: label, Method: contract.method, Group: "2"}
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

func (argument typeMember) inheritedArgumentLabel(names map[typeMember]string, depth int) string {
	if name, ok := names[argument]; ok {
		return name
	}
	if depth >= maxAliasDepth {
		return argument.name
	}

	// Compute a structural alias while its indexes still refer to the
	// defining module. Leave nominal constructors and their inputs intact.
	if parts := splitTypeList(argument.name, '&'); len(parts) > 1 {
		names[argument] = argument.name
		for i, part := range parts {
			arg := argument.scope.scopedArgument(part, make(map[aliasReference]bool))
			parts[i] = arg.inheritedArgumentLabel(names, depth+1)
		}
		names[argument] = strings.Join(parts, " & ")
		return names[argument]
	}
	alias := argument.declarationAlias()
	if len(alias.parameters) > 0 && strings.HasPrefix(alias.target, "{") && strings.Contains(alias.target, "[") {
		if shape, ok := argument.record(make(map[aliasReference]bool)); ok {
			names[argument] = shape.render(func(field typeMember) string { return field.resolvedName(make(map[aliasReference]bool)) })
			return names[argument]
		}
	}
	return argument.renderBoundName(names, 0)
}

// Render a caller's object aliases once for all fields and methods on an
// instance, including inherited ones. Keep package constructors opaque.
func (argument typeMember) classArgumentLabel(names map[typeMember]string, depth int) string {
	if name, ok := names[argument]; ok {
		return name
	}
	// A repeated alias can double the rendered text at each level. A
	// recursive generic may also create a fresh specialization on each call.
	const maxLabelBytes = 16 << 10
	if depth >= maxAliasDepth || len(argument.name) > maxLabelBytes {
		return argument.name
	}
	label := argument.resolvedName(make(map[aliasReference]bool))
	names[argument] = label
	if argument.scope.isPackageDependency() || len(label) > maxLabelBytes {
		return label
	}
	shape, ok := objectShape(label, argument.scope)
	if !ok {
		return label
	}
	names[argument] = argument.name
	remaining := maxLabelBytes - len(label)
	for i, field := range shape.fields {
		name := field.member.classArgumentLabel(names, depth+1)
		remaining -= len(name) - len(field.member.name)
		if remaining < 0 {
			names[argument] = label
			return label
		}
		shape.fields[i].member.name = name
		if field.readonly {
			shape.fields[i].name = "readonly " + field.name
		}
	}
	expanded := shape.render(func(field typeMember) string { return field.name })
	if len(expanded) <= maxLabelBytes {
		label = expanded
	}
	names[argument] = label
	return label
}

func completionSignature(signature genericSignature, result string, specialize func(string) string) string {
	parameters := signature.typeParameters
	prefix := ""
	if len(parameters) > 0 {
		var generics []string
		for _, parameter := range parameters {
			label := parameter.Name.Name
			if parameter.Const {
				label = "const " + label
			}
			if parameter.Constraint != nil {
				label += " extends " + specialize(parameter.Constraint.Name)
			}
			if parameter.DefaultType != nil {
				label += " = " + specialize(parameter.DefaultType.Name)
			}
			generics = append(generics, label)
		}
		prefix = "<" + strings.Join(generics, ", ") + ">"
	}
	labels := make([]string, 0, len(signature.parameters))
	for _, parameter := range signature.parameters {
		labels = append(labels, parameterLabel(parameter)+": "+specialize(typeName(parameter.TypeAnnotation, "unknown")))
	}
	return prefix + "(" + strings.Join(labels, ", ") + ") => " + specialize(result)
}

func (signature genericSignature) completionSpecializer(origin *scope, names map[typeMember]string) func(string) string {
	return func(value string) string {
		if origin == nil {
			return value
		}
		return methodCompletionType(origin, signature.typeParameters, value, func(argument typeMember) string {
			return argument.classArgumentLabel(names, 0)
		})
	}
}

// In a receiver block the binding already points to the chosen overload.
// Render the same generic signature as an explicit member access.
func (b Binding) MethodCompletionType(result string) string {
	signature := genericSignatureOf(b.Declaration)
	return completionSignature(signature, result, signature.completionSpecializer(b.declaredIn, make(map[typeMember]string)))
}

func (r *Result) classCompletionMember(name string, binding *Binding, group string, origin *scope, names map[typeMember]string) ClassMember {
	member := ClassMember{Name: name, Group: group, Type: "Function"}
	if binding == nil {
		return member
	}
	method, _ := binding.Declaration.(*syntax.Method)
	signature := declaredSignatureOf(binding.Declaration)
	specialize := signature.completionSpecializer(origin, names)
	value := binding.Type
	if method != nil {
		if inferred := r.methodResults[method]; inferred != "" {
			value = inferred
		}
		if method.Accessor == "" {
			if method.ReturnType == nil && !method.Generator {
				value = callableResult("void", method.Async || method.Sync, false)
			}
			member.Method, member.Operator = true, method.Operator
			member.Type = completionSignature(signature, value, specialize)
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

// ExtensionFilter resolves a receiver once per completion request. Local
// and auto-imported extensions use the same type and eligibility rules.
func (r *Result) ExtensionFilter(receiver syntax.Node) func(Extension) bool {
	name := extensionReceiverBase(r.receiverTypeWithArguments(receiver))
	box := primitiveBox(name)
	var receivers map[string]bool
	return func(extension Extension) bool {
		if name == "" || extension.Declaration == nil || extension.Instance || strings.HasPrefix(extension.Name, "operator") {
			return false
		}
		if name == extension.Receiver || extension.Generic || box != "" && primitiveBox(extension.Receiver) == box {
			return true
		}
		if receivers == nil {
			origin := r.expressionType(receiver, r.lexicalScope(receiver.Location().Start.Offset)).scope
			receivers = make(map[string]bool)
			for candidate := range r.extensionReceiverNames(name, origin) {
				receivers[candidate] = true
			}
		}
		return receivers[extension.Receiver]
	}
}

// ExtensionMembers returns the visible declarations matching the receiver.
func (r *Result) ExtensionMembers(accept func(Extension) bool) []Extension {
	var members []Extension
	for _, overloads := range r.extensions {
		for _, member := range overloads {
			if accept(*member) {
				members = append(members, *member)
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
	Name     string
	Kind     string
	Type     string
	Callable bool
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
		if !explicit || entry.TypeOnly {
			continue
		}
		var kind string
		switch decl := entry.Declaration.(type) {
		case *syntax.Variable:
			for _, variable := range decl.Declarators() {
				var annotation string
				if decl.Declared {
					annotation = typeName(variable.TypeAnnotation, "")
				}
				callable := strings.HasPrefix(annotation, "{ (") || strings.HasPrefix(annotation, "{ <") ||
					((strings.HasPrefix(annotation, "(") || strings.HasPrefix(annotation, "<")) && topLevelTypeIndex(annotation, " => ") > 0)
				for _, name := range syntax.BindingIdentifiers(variable.Name) {
					result = append(result, NamespaceMember{Name: name.Name, Kind: "variable", Type: annotation, Callable: callable})
				}
			}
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
				result = append(result, NamespaceMember{Name: name.Name, Kind: kind})
			}
		}
		if entry.Specifiers != nil {
			for _, specifier := range *entry.Specifiers {
				if !specifier.TypeOnly {
					result = append(result, NamespaceMember{Name: specifier.Exported.Name, Kind: "export"})
				}
			}
		}
	}
	return result
}

// A method or property may return a bound type parameter from a mapped
// field. Specialize that projection without expanding aliases on unrelated
// receivers that use the same declaration.
func (r *Result) projectedReceiver(node syntax.Node) bool {
	for {
		value := r.typeMembers[node]
		if _, indexes := indexedType(value.name); len(indexes) != 0 || strings.Contains(value.name, " extends ") {
			return true
		}
		if _, bound := value.scope.typeParameter(value.name); !bound {
			return false
		}
		if call, ok := node.(*syntax.Call); ok {
			node = call.Callee
		}
		member, ok := node.(*syntax.Member)
		if !ok {
			return false
		}
		node = member.Object
	}
}

// RecordCompletionMembers also identifies interfaces in the receiver's
// declaration scope, including those returned by imported functions.
func (r *Result) RecordCompletionMembers(receiver syntax.Node) ([]RuntimeMember, bool) {
	caller := r.lexicalScope(receiver.Location().Start.Offset)
	if caller == nil {
		return nil, false
	}
	value := r.expressionType(receiver, caller)
	if value.scope == nil || value.projection != nil && value.projection.name == value.name {
		return nil, false
	}
	// Only the non-null receiver can supply properties. Keep the original
	// flow type for nullable access diagnostics and the expression result.
	if strings.ContainsAny(value.name, "?|") && nullishUnion(value.name) {
		value.name = assertedNonNullType(value.name)
	}
	if value.shape == nil && r.projectedReceiver(receiver) {
		seen := make(map[aliasReference]bool)
		if branch, ok := value.projectedBranch(seen); ok {
			value = branch
		}
		projected := value.scope.scopedArgument(value.name, seen)
		if projected.declarationAlias().object != nil {
			value = projected
			if _, args := typeReference(value.name); len(args) > 0 {
				value.name = value.projectedLabel(seen, 0)
			}
		}
	}
	isInterface := value.declarationAlias().object != nil
	if !isInterface && value.shape == nil {
		if parts := value.constituents('&', make(map[aliasReference]bool)); len(parts) > 1 {
			var members []RuntimeMember
			for _, part := range parts {
				for _, item := range r.classMembersForType(part, false, caller) {
					if item.Name != "constructor" {
						members = append(members, RuntimeMember{Name: item.Name, Type: item.Type, Method: item.Method})
					}
				}
				members = append(members, recordCompletionFields(part, part.declarationAlias().object != nil)...)
			}
			return members, false
		}
	}
	return recordCompletionFields(value, isInterface), isInterface
}

// Render a generic source once for all keys of an identity projection.
// Its indexed name preserves the builder arguments without materializing
// every nested field in every completion item.
func projectedRecordName(source string, origin *scope, names map[typeMember]string) string {
	target, indexes := indexedType(source)
	if len(indexes) != 1 {
		return ""
	}
	if _, ok := origin.typeParameter(target); !ok {
		return ""
	}
	projected, ok := origin.indexedTypeMember(source, make(map[aliasReference]bool))
	if !ok {
		return ""
	}
	if _, args := typeReference(projected.name); len(args) == 0 {
		return ""
	}
	return projected.renderBoundName(names, 0)
}

func recordCompletionFields(value typeMember, isInterface bool) []RuntimeMember {
	mode := plainRecord
	if isInterface {
		mode = recordForCompletion
	}
	shape, known := value.recordShape(make(map[aliasReference]bool), mode)
	if !known {
		return nil
	}
	names := make(map[typeMember]string)
	projection := projectedRecordName(shape.projectionSource, value.scope, names)
	declared := make(map[string]bool)
	var members []RuntimeMember
	for _, field := range shape.fields {
		name := propertyKey(field.name)
		if isInterface {
			if declared[name] {
				continue
			}
			declared[name] = true
		}
		typ := field.member
		if method, ok := typ.method.(*syntax.InterfaceMethod); ok {
			specialize := func(annotation string) string {
				return methodCompletionType(typ.scope, method.TypeParameters, annotation, func(argument typeMember) string {
					return argument.renderBoundName(names, 0)
				})
			}
			members = append(members, interfaceMethodCompletion(method, specialize))
			continue
		}
		if isInterface {
			// A function-valued property is still a field. Show its declared
			// type, without adding the optional read suffix or a call snippet.
			members = append(members, RuntimeMember{Name: name, Type: typ.renderBoundName(names, 0), Computed: !typeIdentifier(name)})
			continue
		}
		if projection != "" {
			members = append(members, RuntimeMember{Name: name, Type: projection + "[" + strconv.Quote(name) + "]", Computed: !typeIdentifier(name)})
			continue
		}
		typ = field.readType()
		// Resolve indexed property types in their mapped key's scope before
		// rendering an inline object. Text substitution alone loses that scope.
		seen := make(map[aliasReference]bool)
		if strings.HasPrefix(typ.name, "{") && strings.Contains(typ.name, "[") {
			if properties, ok := typ.record(seen); ok {
				typ.shape = properties
			}
		}
		valueType := optionalTypeLabel(joinedTypeUnion([]string{typ.projectedLabel(seen, 0)}))
		_, _, callable := functionTypeParts(valueType)
		members = append(members, RuntimeMember{Name: name, Type: valueType, Method: callable, Computed: !typeIdentifier(name)})
	}
	return members
}

// A mapped field can wrap a second indexed interface. Keep the names of
// those interfaces in display text while structural checks still use object.
func (member typeMember) projectedLabel(seen map[aliasReference]bool, depth int) string {
	if depth >= maxAliasDepth {
		return member.name
	}
	nested := func(value typeMember) string { return value.projectedLabel(seen, depth+1) }
	if member.shape == nil {
		if argument := member.scope.scopedArgument(member.name, seen); argument != member {
			return nested(argument)
		}
		if branch, ok := member.projectedBranch(seen); ok {
			return nested(branch)
		}
		if alias := member.declarationAlias(); alias.object != nil && alias.scope.isPackageDependency() {
			base, args := typeReference(member.name)
			if len(args) == 0 {
				return member.name
			}
			for i, arg := range args {
				args[i] = nested(typeMember{name: arg, scope: member.scope})
			}
			return base + "<" + strings.Join(args, ", ") + ">"
		}
	}
	label := member.resolvedName(seen)
	// Nested object properties display an empty object as object, while
	// an empty generic argument retains its structural spelling.
	if depth > 0 && strings.HasPrefix(label, "{") && label != "{}" {
		// A recursive alias can reach the same object through a fresh
		// specialization. Keep its name at that point.
		if shape, ok := member.record(seen); ok {
			if alias := member.declarationAlias(); alias.definition != nil {
				ref := aliasReference{definition: alias.definition}
				if ref.active(seen) {
					return member.name
				}
				seen[ref] = true
				defer delete(seen, ref)
			}
			return shape.render(func(field typeMember) string {
				if field.name == "{}" {
					return "object"
				}
				return nested(field)
			})
		}
	}
	return label
}

// Evaluate bound queries inside generic arguments without expanding the
// surrounding aliases. Leave symbolic annotations in their declaration scope.
func (member typeMember) completionQueryName(names map[typeMember]string) (string, bool) {
	if !strings.Contains(member.name, "keyof ") && !strings.Contains(member.name, "[") {
		return "", false
	}
	if target, ok := strings.CutPrefix(member.name, "keyof "); ok {
		if argument, bound := member.scope.typeParameter(target); bound {
			if shape, found := argument.recordShape(make(map[aliasReference]bool), recordWithStringIndex); found {
				return shape.keys(), true
			}
		}
		return "", false
	}
	base, args := typeReference(member.name)
	if len(args) > 0 {
		for _, part := range strings.Split(base, ".") {
			if !typeIdentifier(part) {
				return "", false
			}
		}
		for i, arg := range args {
			args[i] = typeMember{name: arg, scope: member.scope}.renderBoundName(names, 0)
		}
		return base + "<" + strings.Join(args, ", ") + ">", true
	}
	if target, indexes := indexedType(member.name); len(indexes) != 0 {
		if _, bound := member.scope.typeParameter(target); bound {
			if value, ok := member.scope.indexedTypeMember(member.name, make(map[aliasReference]bool)); ok {
				return value.renderBoundName(names, 0), true
			}
		}
	}
	return "", false
}

// Keep method-local parameters independent of same-named receiver arguments.
func methodCompletionType(origin *scope, parameters []*syntax.TypeParameter, annotation string, render func(typeMember) string) string {
	return rewriteTypeNames(annotation, func(name string) (string, bool) {
		for _, parameter := range parameters {
			if parameter.Name.Name == name {
				return "", false
			}
		}
		argument, ok := origin.typeParameter(name)
		if !ok {
			return "", false
		}
		return render(argument), true
	})
}

func (value typeMember) declarationAlias() typeAlias {
	// A fluent call retains the bound receiver as its return type.
	for {
		argument, ok := value.scope.typeParameter(value.name)
		if !ok || argument == value {
			break
		}
		value = argument
	}
	base, _ := typeReference(value.name)
	for owner := value.scope; owner != nil; owner = owner.parent {
		if alias, found := owner.aliasAt(base); found {
			return alias
		}
	}
	return typeAlias{}
}
