package analysis

import (
	"iter"
	"maps"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Extension struct {
	Declaration syntax.Node
	Owner       *syntax.Class
	Name        string
	Receiver    string
	RuntimeName string
	Argument    string
	Type        string
	Instance    bool
	Getter      bool
	Setter      string
	Callback    bool
	Visible     bool
	Generic     bool
	imported    bool
	scope       *scope
}

type OperatorCall struct {
	Extension
	Comparison string
	Negate     bool
}

// SourcePath identifies the file that declares the extension.
func (extension Extension) SourcePath() string {
	return extension.scope.filePath()
}

// NameIdentifier points to the source spelling, even for an imported alias.
func (extension Extension) NameIdentifier() *syntax.Identifier {
	if names := declarationNames(extension.Declaration); len(names) == 1 {
		return names[0]
	}
	return nil
}

func (r *Result) MemberExtension(member *syntax.Member) (Extension, bool) {
	extension, found := r.extensionMembers[member]
	return extension, found
}

func (r *Result) resolveExtensionMember(node *syntax.Member, extension Extension, caller *scope) string {
	origin := extension.scope
	if origin == nil {
		origin = caller
	}
	if types := extension.receiverArguments(extensionTargetType(node, r.Types[node.Object])); len(types) > 0 {
		origin = origin.child()
		origin.arguments = make(map[string]typeMember, len(types))
		for name, actual := range types {
			origin.arguments[name] = caller.scopedArgument(actual, make(map[aliasReference]bool))
		}
		extension.scope = origin
		extension.Type = substituteTypeNames(extension.Type, types)
		extension.Argument = substituteTypeNames(extension.Argument, types)
	}
	r.extensionMembers[node] = extension
	member := typeMember{name: extension.Type, scope: origin}
	switch declaration := extension.Declaration.(type) {
	case *syntax.Variable:
		member.declaration = declaration.Name
		if extension.Getter {
			r.GetterCalls[node] = extension.RuntimeName
		}
	case *syntax.Function:
		member.declaration, member.method = declaration.Name, declaration
	}
	r.typeMembers[node] = member
	return origin.resolveType(extension.Type)
}

// Bind the receiver's type arguments in declaration order. The parameter
// names need not be T, and may occur inside a composite return type.
func (extension Extension) receiverArguments(receiver string) map[string]string {
	var arguments []*syntax.Identifier
	var parameters []*syntax.TypeParameter
	switch declaration := extension.Declaration.(type) {
	case *syntax.Function:
		arguments, parameters = declaration.ReceiverTypeArguments, declaration.TypeParameters
	case *syntax.Variable:
		arguments, parameters = declaration.ReceiverTypeArguments, declaration.TypeParameters
	}
	if len(arguments) == 0 || len(parameters) == 0 {
		return nil
	}
	base, actual := typeReference(receiver)
	if element, _, array := arrayType(receiver); array {
		base, actual = "Array", []string{element}
	}
	if extension.Receiver != base || len(actual) != len(arguments) {
		return nil
	}
	types := make(map[string]string, len(actual))
	for i, argument := range arguments {
		for _, parameter := range parameters {
			if parameter.Name.Name == argument.Name {
				types[argument.Name] = actual[i]
			}
		}
	}
	return types
}

func (r *Result) lookupExtension(receiver, name, argument string) (Extension, bool) {
	return r.findExtension(receiver, name, argument, false)
}

func (r *Result) findExtension(receiver, name, argument string, importedOnly bool) (Extension, bool) {
	original := receiver
	for receiver := range r.extensionReceiverNames(extensionReceiverBase(receiver), nil) {
		for _, candidate := range r.extensions[receiver+"."+name] {
			extension := *candidate
			if importedOnly && !extension.imported {
				continue
			}
			if extension.Instance && strings.HasPrefix(name, "operator[") {
				extension = r.specializeIndexOperator(extension, original)
			}
			if !extension.isUnaryOperator() && (extension.Argument == "any" || extension.Argument == argument || argument == "any") {
				if extension.Type == "this" {
					extension.Type = original
				}
				return extension, true
			}
		}
	}
	for _, candidate := range r.extensions["T."+name] {
		extension := *candidate
		if (!importedOnly || extension.imported) && extension.Generic && !extension.isUnaryOperator() {
			if extension.Type == "T" {
				extension.Type = original
			}
			return extension, true
		}
	}
	return Extension{}, false
}

// Check inherited package extensions only after real members. An explicitly
// imported extension on the exact receiver is resolved before this fallback.
func (r *Result) memberExtension(node *syntax.Member, receiver, name string, caller *scope) (Extension, bool) {
	if len(r.ImportedExtensions[name]) == 0 {
		return r.lookupExtension(receiver, name, "any")
	}
	return r.receiverExtension(receiver, name, r.expressionType(node.Object, caller).scope)
}

// A package or DOM base type can provide an extension even if it is not imported directly.
func (r *Result) receiverExtension(receiver, name string, origin *scope) (Extension, bool) {
	if len(r.extensions) == 0 {
		return Extension{}, false
	}
	for candidate := range r.extensionReceiverNames(receiver, origin) {
		if extension, ok := r.lookupExtension(candidate, name, "any"); ok {
			return extension, true
		}
	}
	return Extension{}, false
}

// Keep the full receiver for specialization. Follow each base in the scope
// that declares it, even when the caller imported only the leaf class.
func (r *Result) extensionReceiverNames(receiver string, origin *scope) iter.Seq[string] {
	return func(yield func(string) bool) {
		if receiver == "" || !yield(receiver) {
			return
		}
		base := extensionReceiverBase(receiver)
		if primitive := primitiveType(base); primitive != "" && primitive != base {
			yield(primitive)
			return
		}
		// Prefer an exact declaration. An int can also use number extensions,
		// but sharing a boxed interface alone does not permit the reverse.
		if base != "number" && isNumberType(base) {
			yield("number")
			return
		}
		if origin == nil {
			for range len(r.classes) {
				base = r.classes[base].Parent
				if base == "" || !yield(base) {
					return
				}
			}
			return
		}
		for info := range r.classHierarchy(base, origin) {
			if name := info.Declaration.Name.Name; name != base && !yield(name) {
				return
			}
		}
		if r.domLibrary && domTypeNames()[base] {
			for parent := range r.interfaceHierarchy(base) {
				if parent != base && !yield(parent) {
					return
				}
			}
		}
	}
}

// Both indexes must see the same inferred return type after the body is
// checked. Import aliases and call-site specialization operate on copies.
func (r *Result) installExtension(ext Extension, exported bool) {
	key := ext.Receiver + "." + ext.Name
	r.extensions[key] = append(r.extensions[key], &ext)
	if exported {
		r.ExportedExtensions[ext.Name] = append(r.ExportedExtensions[ext.Name], &ext)
	} else if ext.imported {
		r.ImportedExtensions[ext.Name] = append(r.ImportedExtensions[ext.Name], &ext)
	}
}

func (r *Result) analyzeExtensionProperty(property *syntax.Variable, parent *scope) {
	receiver := property.ReceiverType.Name
	if len(property.Accessors) > 0 && !r.knownExtensionReceiver(property, parent) {
		r.addIssue(property.ReceiverType, CodeUnknownType,
			"Unknown type '%s'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter", receiver)
	}
	local := r.extensionScope(receiver, parent)
	extension := propertyExtension(property)
	extension.scope = local
	if property.Initializer != nil {
		target := typeMember{name: extension.Type, scope: local}.comparisonType()
		actual := r.expressionInContext(property.Initializer, local, false, target)
		if property.TypeAnnotation == nil {
			extension.Type = actual
		} else if !r.annotatedAssignable(property.Initializer, actual, local, target) {
			r.addIssue(property.Name, CodeTypeMismatch, "Type '%s' is not assignable to type '%s'", actual, target.name)
		}
	}
	for _, accessor := range property.Accessors {
		accessorScope := r.parameterScope(accessor.Parameters, local, true, property.TypeParameters, accessor.ReturnType)
		r.callableBody(accessor.Body, accessor.Name, accessor.ReturnType, accessorScope, false, false, false)
	}
	r.installExtension(extension, true)
}

func propertyExtension(property *syntax.Variable) Extension {
	extension := Extension{
		Declaration: property, Name: property.Name.(*syntax.Identifier).Name, Receiver: property.ReceiverType.Name,
		RuntimeName: property.GetterRuntimeName(), Argument: "any", Type: typeName(property.TypeAnnotation, "any"),
		Getter: len(property.Accessors) == 0,
	}
	for _, accessor := range property.Accessors {
		if accessor.Accessor == "get" {
			extension.Getter = true
		} else {
			extension.Setter = property.SetterRuntimeName()
		}
	}
	return extension
}

// ExtensionDeclarations lists the source extensions available for auto-import.
func ExtensionDeclarations(program *syntax.Program) []Extension {
	var extensions []Extension
	for _, statement := range program.Body {
		if export, ok := statement.(*syntax.Export); ok {
			if export.TypeOnly {
				continue
			}
			statement = export.Declaration
		}
		switch node := statement.(type) {
		case *syntax.Variable:
			if node.ReceiverType != nil {
				extensions = append(extensions, propertyExtension(node))
			}
		case *syntax.Function:
			if node.ReceiverType != nil {
				extensions = append(extensions, functionExtension(node))
			}
		}
	}
	return extensions
}

func (r *Result) knownExtensionReceiver(property *syntax.Variable, scope *scope) bool {
	name := property.ReceiverType.Name
	if !typeIdentifier(name) || primitiveType(name) != "" || scope.lookup(name) != nil || r.Interface(name) != nil {
		return true
	}
	for current := scope; current != nil; current = current.parent {
		if _, declared := current.aliasAt(name); declared {
			return true
		}
	}
	return slices.ContainsFunc(property.TypeParameters, func(parameter *syntax.TypeParameter) bool {
		return parameter.Name.Name == name
	})
}

func (r *Result) registerFunctionExtension(node *syntax.Function, origin *scope) {
	extension := functionExtension(node)
	extension.scope = origin
	r.installExtension(extension, true)
}

func functionExtension(node *syntax.Function) Extension {
	result := typeName(node.ReturnType, "any")
	receiver := node.ReceiverType.Name
	name := node.Name.Name
	if node.Operator != "" && result == "any" {
		result = receiver
	}
	callback, visible := false, false
	if len(node.Parameters) > 0 {
		callback, visible = receiverParameters(node.Parameters[0])
	}
	generic := false
	for _, parameter := range node.TypeParameters {
		if parameter.Name.Name == receiver {
			generic = true
		}
	}
	return Extension{
		Declaration: node, Name: name, Receiver: receiver, RuntimeName: node.RuntimeName(),
		Argument: firstParameterType(node.Parameters), Type: result, Callback: callback, Visible: visible, Generic: generic,
	}
}

func (r *Result) registerClassOperators(node *syntax.Class) {
	for _, member := range node.Members {
		if method, ok := member.(*syntax.Method); ok && method.Operator != "" {
			extension := Extension{
				Declaration: method, Owner: node, Name: method.Name.Name, Receiver: node.Name.Name,
				RuntimeName: syntax.OperatorRuntimeName(method.Operator, method.Parameters),
				Argument:    firstParameterType(method.Parameters),
				Type:        typeName(method.ReturnType, "any"), Instance: true,
			}
			if extension.isUnaryOperator() && method.ReturnType == nil {
				extension.Type = node.Name.Name
			}
			r.installExtension(extension, false)
		}
	}
}

func (extension Extension) isUnaryOperator() bool {
	if extension.Name != "operator+" && extension.Name != "operator-" {
		return false
	}
	switch declaration := extension.Declaration.(type) {
	case *syntax.Function:
		return len(declaration.Parameters) == 0
	case *syntax.Method:
		return len(declaration.Parameters) == 0
	default:
		return false
	}
}

func (r *Result) unaryOperator(node *syntax.Unary, operand string, origin *scope) string {
	switch operand {
	case "int", "number":
		return operand
	case "bigint", "long":
		if node.Operator == "-" {
			return operand
		}
	}
	if !typeIdentifier(operand) || primitiveType(operand) != "" {
		return "unknown"
	}
	for _, extension := range r.extensions[operand+".operator"+node.Operator] {
		if extension.isUnaryOperator() {
			r.OperatorCalls[node] = OperatorCall{Extension: *extension}
			return extension.Type
		}
	}
	class, _ := origin.classType(operand)
	if class != nil || r.Interface(operand) != nil {
		r.addIssue(node, CodeSemanticError, "Unary operator '%s' is not defined for type '%s'", node.Operator, operand)
	}
	return "unknown"
}

func firstParameterType(parameters []*syntax.Parameter) string {
	if len(parameters) == 0 {
		return "any"
	}
	name := typeName(parameters[0].TypeAnnotation, "any")
	if parameters[0].Rest {
		name = strings.TrimSuffix(name, "[]")
	}
	return name
}

func (r *Result) operator(node *syntax.Binary, left, right string) (OperatorCall, bool) {
	operation := node.Operator
	if node.Kind == syntax.AssignmentExpression {
		if operation == "=" || syntax.IsOptionalChain(node.Left) {
			return OperatorCall{}, false
		}
		operation = strings.TrimSuffix(operation, "=")
	}
	if operator, ok := r.lookupExtension(left, "operator"+operation, right); ok {
		return OperatorCall{Extension: operator}, true
	}
	if node.Operator == "!=" {
		if operator, ok := r.lookupExtension(left, "operator==", right); ok {
			return OperatorCall{Extension: operator, Negate: true}, true
		}
	}
	switch node.Operator {
	case "<", "<=", ">", ">=", "==", "!=":
		if operator, ok := r.lookupExtension(left, "operator<=>", right); ok {
			return OperatorCall{Extension: operator, Comparison: node.Operator}, true
		}
	}
	return OperatorCall{}, false
}

func (r *Result) extensionScope(receiver string, parent *scope) *scope {
	local := parent.child()
	local.names["this"] = &Binding{Type: receiver, Kind: "extensionReceiver"}
	if receiver == "Array" {
		local.names["length"] = &Binding{Type: "number", Kind: "extensionMember"}
	}
	if r.Interface(receiver) != nil {
		if shape, ok := (typeMember{name: receiver, scope: parent}).record(make(map[aliasReference]bool)); ok {
			for _, field := range shape.fields {
				member := field.readType()
				local.names[field.name] = &Binding{Type: member.resolvedName(make(map[aliasReference]bool)), Kind: "extensionMember", member: member}
			}
		}
		for _, name := range slices.Sorted(maps.Keys(r.classes)) {
			if r.classImplementsReceiver(name, receiver) {
				r.bindExtensionClassMembers(local, name)
			}
		}
	}
	base, arguments := typeReference(receiver)
	r.bindExtensionClassMembers(local, receiver)
	if r.domLibrary && domTypeNames()[base] {
		walkRuntimeMembers(base, arguments, func(node syntax.Node, replacements map[string]string) bool {
			var name, annotation *syntax.Identifier
			switch member := node.(type) {
			case *syntax.InterfaceProperty:
				name, annotation = member.Name, member.TypeAnnotation
			case *syntax.InterfaceMethod:
				name, annotation = member.Name, member.ReturnType
			}
			if name != nil && local.names[name.Name] == nil {
				value := substituteTypeNames(typeName(annotation, "any"), replacements)
				local.names[name.Name] = &Binding{Name: name, Type: value, Declaration: node, Kind: "extensionMember"}
			}
			return true
		})
	}
	return local
}

func (r *Result) bindExtensionClassMembers(local *scope, receiver string) {
	var interfaces mergedInterfaces
	base, arguments := typeReference(receiver)
	caller := local
	for info, origin := range r.classHierarchy(base, local) {
		instance := specializeClass(info.Declaration, origin, arguments, caller)
		interfaces.include(info.Declaration, origin, instance)
		for key, binding := range info.Members {
			if _, static := classMemberAccess(binding.Declaration); !static && local.names[key] == nil {
				copy := *binding
				copy.Kind = "extensionMember"
				copy.declaredIn = instance
				if binding.Kind == "field" {
					copy.Type = instance.substituteArguments(copy.Type, make(map[aliasReference]bool))
					if field, ok := copy.Declaration.(*syntax.Field); ok && field.TypeAnnotation == nil && copy.Type == "any" {
						if literal, ok := field.Initializer.(*syntax.Literal); ok {
							copy.Type = literalType(literal)
						}
					}
				}
				// Until a call supplies arguments, present the first overload.
				if method, ok := copy.Declaration.(*syntax.Method); ok && copy.overloaded {
					for first := range classOverloads(copy.methodOwner, method) {
						copy.bindReceiverMethod(first, local.names["this"])
						break
					}
				}
				if copy.Type == "this" {
					copy.Type = local.names["this"].Type
				}
				local.names[key] = &copy
			}
		}
		_, arguments = typeReference(typeName(info.Declaration.ExtendsType, ""))
		caller = instance
	}
	for field := range interfaces.fields {
		name := propertyKey(field.name)
		if local.names[name] != nil {
			continue
		}
		member := field.readType()
		id, _ := member.sourceName().(*syntax.Identifier)
		binding := &Binding{Name: id, Type: member.name, Kind: "extensionMember", Declaration: id, declaredIn: member.scope, member: member}
		if method, ok := member.method.(*syntax.InterfaceMethod); ok {
			binding.Declaration = method
			binding.Type = typeName(method.ReturnType, "void")
			if binding.Type == "this" {
				binding.Type = local.names["this"].Type
			}
		} else {
			binding.Type = member.scope.substituteArguments(member.name, make(map[aliasReference]bool))
		}
		local.names[name] = binding
	}
}

func (r *Result) classImplementsReceiver(name, receiver string) bool {
	for checked := 0; checked < len(r.classes) && name != ""; checked++ {
		class := r.classes[name]
		if declaration := class.Declaration; declaration != nil {
			for _, implemented := range declaration.ImplementsTypes {
				if r.interfaceExtendsReceiver(implemented.Name, receiver) {
					return true
				}
			}
		}
		if r.interfaceExtendsReceiver(class.Parent, receiver) {
			return true
		}
		name = class.Parent
	}
	return false
}

func (r *Result) interfaceExtendsReceiver(name, receiver string) bool {
	for base := range r.interfaceHierarchy(name) {
		if base == receiver {
			return true
		}
	}
	return false
}

// Walk nearest bases first, breaking ties in declaration order.
func (r *Result) interfaceHierarchy(name string) iter.Seq[string] {
	return func(yield func(string) bool) {
		queue := []string{name}
		seen := make(map[string]bool)
		for len(queue) != 0 {
			base, _ := typeReference(queue[0])
			queue = queue[1:]
			if seen[base] {
				continue
			}
			seen[base] = true
			if !yield(base) {
				return
			}
			var declarations []*syntax.Interface
			if declaration := r.Interface(base); declaration != nil {
				declarations = []*syntax.Interface{declaration}
			} else if r.domLibrary && domTypeNames()[base] {
				declarations = runtimeInterfaceDeclarations(base)
			}
			for _, declaration := range declarations {
				for _, parent := range declaration.ExtendsTypes {
					queue = append(queue, parent.Name)
				}
			}
		}
	}
}
