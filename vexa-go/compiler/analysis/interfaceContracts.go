package analysis

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type InterfaceContractDiagnostic struct {
	ClassName     string `json:"className"`
	InterfaceName string `json:"interfaceName"`
	MemberName    string `json:"memberName"`
	ActualType    string `json:"actualType,omitempty"`
	ExpectedType  string `json:"expectedType,omitempty"`
}

type contractMember struct {
	name       *syntax.Identifier
	typeRef    typeMember
	parameters []*syntax.Parameter
	method     bool
}

func (r *Result) checkInterfaceContracts(class *syntax.Class, origin *scope) {
	checked := make(map[*syntax.Interface]bool)
	interfaces := class.ImplementsTypes
	if class.ExtendsType != nil {
		if parent, _ := origin.classType(origin.parentName(class)); parent == nil {
			interfaces = append([]*syntax.Identifier{class.ExtendsType}, interfaces...)
		}
	}
	for _, implemented := range interfaces {
		declaration, instance := resolveInterfaceContract(implemented.Name, origin)
		if declaration == nil || checked[declaration] {
			continue
		}
		checked[declaration] = true
		for _, required := range inheritedInterfaceFields(declaration, instance, make(map[*syntax.Interface]bool)) {
			expected := fieldContractMember(required)
			actual, known := r.classContractMember(class, origin, required.name, false)
			data := InterfaceContractDiagnostic{ClassName: class.Name.Name, InterfaceName: declaration.Name.Name, MemberName: required.name}
			prefix := fmt.Sprintf("Class '%s' incorrectly implements interface '%s'. Property '%s'", data.ClassName, data.InterfaceName, data.MemberName)
			if !known {
				if !required.optional && !contractAllowsUndefined(required.member) {
					r.Issues = append(r.Issues, Issue{Code: CodeImplementsMissingMember, Message: prefix + " is missing", Range: class.Name.Range, Data: data})
				}
				continue
			}
			if r.satisfiesMemberContract(actual, expected) {
				continue
			}
			location := class.Name.Range
			if actual.name != nil && class.Range.Start.Offset <= actual.name.Range.Start.Offset && actual.name.Range.End.Offset <= class.Range.End.Offset {
				location = actual.name.Range
			}
			data.ActualType, data.ExpectedType = actual.label(), expected.label()
			r.Issues = append(r.Issues, Issue{
				Code: CodeImplementsIncompatibleMember, Range: location, Data: data,
				Message: fmt.Sprintf("%s is of type '%s' but expected '%s'", prefix, data.ActualType, data.ExpectedType),
			})
		}
	}
}

func (r *Result) InterfaceMember(class *syntax.Class, diagnostic InterfaceContractDiagnostic) (MemberSignature, bool) {
	binding := r.Bindings[class.Name]
	if binding == nil {
		return MemberSignature{}, false
	}
	for _, implemented := range class.ImplementsTypes {
		declaration, origin := resolveInterfaceContract(implemented.Name, binding.declaredIn)
		if declaration == nil || declaration.Name.Name != diagnostic.InterfaceName {
			continue
		}
		for _, field := range inheritedInterfaceFields(declaration, origin, make(map[*syntax.Interface]bool)) {
			if field.name == diagnostic.MemberName {
				member := fieldContractMember(field)
				return MemberSignature{Method: member.method, Parameters: member.parameterList(false),
					ValueType: member.typeRef.resolvedName(make(map[aliasReference]bool))}, true
			}
		}
	}
	return MemberSignature{}, false
}

func resolveInterfaceContract(name string, origin *scope) (*syntax.Interface, *scope) {
	base, arguments := typeReference(name)
	for current := origin; current != nil; current = current.parent {
		if alias, found := current.aliasAt(base); found {
			instance, valid := alias.specialize(origin, arguments, make(map[aliasReference]bool))
			if valid {
				return alias.object, instance
			}
			break
		}
	}
	return nil, nil
}

func ambientInterfaceAssignable(from string, source *scope, to string, target *scope) bool {
	expected, origin := resolveInterfaceContract(to, target)
	if expected == nil || len(expected.TypeParameters) != 0 || !declarationModule(origin.filePath()) {
		return false
	}
	return inheritsAmbientInterface(from, source, expected, make(map[syntax.Node]bool))
}

func inheritsAmbientInterface(name string, origin *scope, expected *syntax.Interface, seen map[syntax.Node]bool) bool {
	if declaration, local := resolveInterfaceContract(name, origin); declaration != nil && !seen[declaration] {
		if declaration == expected {
			return true
		}
		seen[declaration] = true
		for _, parent := range declaration.ExtendsTypes {
			if inheritsAmbientInterface(parent.Name, local, expected, seen) {
				return true
			}
		}
	}
	base, arguments := typeReference(name)
	if class, local := origin.classType(base); class != nil && !seen[class] {
		seen[class] = true
		local = specializeClass(class, local, arguments, origin)
		for _, implemented := range class.ImplementsTypes {
			if inheritsAmbientInterface(implemented.Name, local, expected, seen) {
				return true
			}
		}
		if class.ExtendsType != nil {
			return inheritsAmbientInterface(class.ExtendsType.Name, local, expected, seen)
		}
	}
	return false
}

func inheritedInterfaceFields(declaration *syntax.Interface, origin *scope, seen map[*syntax.Interface]bool) []typeField {
	if declaration == nil || seen[declaration] {
		return nil
	}
	seen[declaration] = true
	var fields []typeField
	names := make(map[string]bool)
	for _, member := range declaration.Members {
		if field, ok := interfaceField(member, declaration, origin); ok && !names[field.name] {
			names[field.name] = true
			fields = append(fields, field)
		}
	}
	for _, parent := range declaration.ExtendsTypes {
		base, instance := resolveInterfaceContract(parent.Name, origin)
		for _, field := range inheritedInterfaceFields(base, instance, seen) {
			if !names[field.name] {
				names[field.name] = true
				fields = append(fields, field)
			}
		}
	}
	return fields
}

func fieldContractMember(field typeField) contractMember {
	if method := field.member.method; method != nil {
		signature := genericSignatureOf(method)
		return contractMember{typeRef: typeMember{name: typeName(signature.returnType, "void"), scope: field.member.scope}, parameters: signature.parameters, method: true}
	}
	return contractMember{typeRef: field.readType()}
}

func (r *Result) classContractMember(class *syntax.Class, origin *scope, name string, static bool) (contractMember, bool) {
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] {
		seen[class] = true
		property := func(identifier *syntax.Identifier, annotation *syntax.Identifier, value syntax.Node) contractMember {
			return contractMember{name: identifier, typeRef: typeMember{name: typeName(annotation, r.Types[value]), scope: origin}}
		}
		var own contractMember
		for _, parameter := range class.PrimaryParameters {
			if !static && parameter.Name.Name == name {
				own = property(parameter.Name, parameter.TypeAnnotation, parameter.DefaultValue)
			}
		}
		for _, member := range class.Members {
			switch member := member.(type) {
			case *syntax.Field:
				if member.Static == static && member.Name.Name == name {
					own = property(member.Name, member.TypeAnnotation, member.Initializer)
					if member.Optional {
						own.typeRef.name += " | undefined"
					}
				}
			case *syntax.Method:
				if member.Static != static {
					continue
				}
				if member.Name.Name == "constructor" {
					for _, parameter := range member.Parameters {
						if identifier, ok := parameter.Name.(*syntax.Identifier); ok && identifier.Name == name && (parameter.AccessModifier != "" || parameter.Readonly) {
							own = property(identifier, parameter.TypeAnnotation, parameter.DefaultValue)
						}
					}
				}
				if member.Name.Name == name && (member.Accessor != "set" || own.name == nil) {
					result := typeName(member.ReturnType, r.inferredContractReturn(member.Body))
					if member.Accessor == "set" && len(member.Parameters) > 0 {
						result = typeName(member.Parameters[0].TypeAnnotation, result)
					}
					if member.Accessor == "" {
						result = callableResult(result, member.Async || member.Sync, member.Generator)
						if member.Generator && member.ReturnType == nil {
							if binding := r.Bindings[member.Name]; binding != nil && binding.Declaration == member {
								result = binding.Type
							}
						}
					}
					own = contractMember{name: member.Name, typeRef: typeMember{name: result, scope: origin}, method: member.Accessor == ""}
					if own.method {
						own.parameters = member.Parameters
					}
				}
			}
		}
		if own.name != nil {
			if len(seen) > 1 {
				own.name = nil
			}
			return own, true
		}
		if !static {
			for _, delegate := range class.Delegates {
				member := typeMember{name: delegate.TypeAnnotation.Name, scope: origin}
				if found, ok := member.at(name, make(map[aliasReference]bool)); ok {
					return fieldContractMember(typeField{member: found}), true
				}
			}
		}
		if class.ExtendsType != nil {
			base, arguments := typeReference(class.ExtendsType.Name)
			parent, parentScope := origin.classType(base)
			if parent != nil {
				alias := typeAlias{parameters: parent.TypeParameters, scope: parentScope}
				if instance, valid := alias.specialize(origin, arguments, make(map[aliasReference]bool)); valid {
					class, origin = parent, instance
					continue
				}
			}
			if parent == nil && !static {
				reference := typeMember{name: class.ExtendsType.Name, scope: origin}
				if member, ok := reference.at(name, make(map[aliasReference]bool)); ok {
					return fieldContractMember(typeField{member: member}), true
				}
			}
		}
		break
	}
	return contractMember{}, false
}

func (r *Result) inferredContractReturn(body *syntax.Block) string {
	if body == nil || len(body.Body) == 0 {
		return "void"
	}
	if len(body.Body) == 1 {
		if returned, ok := body.Body[0].(*syntax.Expression); ok && returned.Kind == syntax.ReturnStatement {
			if value := r.Types[returned.Expression]; value != "" {
				return value
			}
		}
	}
	return "unknown"
}

func (r *Result) satisfiesMemberContract(actual, expected contractMember) bool {
	if actual.method != expected.method {
		return false
	}
	for i, given := range actual.parameters {
		// Implementations may ignore arguments but cannot require extra ones.
		if i >= len(expected.parameters) {
			if !optionalContractParameter(given) {
				return false
			}
			continue
		}
		required := expected.parameters[i]
		if optionalContractParameter(required) && !optionalContractParameter(given) || given.Rest != required.Rest ||
			!r.knownContractAssignable(typeMember{name: typeName(required.TypeAnnotation, "unknown"), scope: expected.typeRef.scope},
				typeMember{name: typeName(given.TypeAnnotation, "unknown"), scope: actual.typeRef.scope}) {
			return false
		}
	}
	return r.knownContractAssignable(actual.typeRef, expected.typeRef)
}

func (r *Result) knownContractAssignable(actual, expected typeMember) bool {
	actual, expected = actual.comparisonType(), expected.comparisonType()
	if actual.name == "" || actual.name == "unknown" || expected.name == "unknown" {
		return true
	}
	return r.expressionAssignableIn(nil, actual.name, expected.name, actual.scope, expected.scope)
}

func contractAllowsUndefined(member typeMember) bool {
	for _, alternative := range member.unionAlternatives(make(map[aliasReference]bool)) {
		name := alternative.resolvedName(make(map[aliasReference]bool))
		if name == "undefined" || strings.HasSuffix(name, "?") {
			return true
		}
	}
	return false
}

func optionalContractParameter(parameter *syntax.Parameter) bool {
	return parameter.Optional || parameter.DefaultValue != nil || parameter.Rest
}

func (member contractMember) label() string {
	result := member.typeRef.resolvedName(make(map[aliasReference]bool))
	if !member.method {
		return result
	}
	return "(" + member.parameterList(true) + ") => " + result
}

func (member contractMember) parameterList(restMarker bool) string {
	parameters := make([]string, 0, len(member.parameters))
	for _, parameter := range member.parameters {
		name := bindingNameText(parameter.Name)
		if optionalContractParameter(parameter) {
			name += "?"
		}
		if parameter.Rest && restMarker {
			name = "..." + name
		}
		annotation := typeMember{name: typeName(parameter.TypeAnnotation, "unknown"), scope: member.typeRef.scope}
		parameters = append(parameters, name+": "+annotation.resolvedName(make(map[aliasReference]bool)))
	}
	return strings.Join(parameters, ", ")
}

func bindingNameText(binding syntax.Node) string {
	if identifier, ok := binding.(*syntax.Identifier); ok {
		return identifier.Name
	}
	names := make([]string, 0)
	for _, identifier := range syntax.BindingIdentifiers(binding) {
		names = append(names, identifier.Name)
	}
	joined := strings.Join(names, ", ")
	if _, object := binding.(*syntax.ObjectBinding); object {
		return "{ " + joined + " }"
	}
	return "[" + joined + "]"
}
