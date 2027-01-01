package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type JSXProperty struct {
	Name        string
	Type        string
	Declaration *syntax.Identifier
	SourcePath  string
	Intrinsic   bool
}

func (r *Result) collectJSXIntrinsicElements(namespace *syntax.Namespace, origin *scope) {
	if len(namespace.Names) != 1 || namespace.Names[0].Name != "JSX" {
		return
	}
	for _, statement := range namespace.Body.Body {
		if declared, ok := declaration(statement).(*syntax.Interface); ok && declared.Name.Name == "IntrinsicElements" {
			r.addJSXIntrinsicElements(declared, origin)
		}
	}
}

func (r *Result) addJSXIntrinsicElements(declaration *syntax.Interface, origin *scope) {
	if shape, known := interfaceShape(declaration, origin, make(map[aliasReference]bool), plainRecord); known {
		r.jsxIntrinsicElements = append(r.jsxIntrinsicElements, shape.fields...)
	}
}

func (r *Result) JSXIntrinsicElements() []JSXProperty {
	return jsxPropertyLabels(r.jsxIntrinsicElements)
}

// JSXElementDeclaration resolves the element type carried by an intrinsic tag's props.
func (r *Result) JSXElementDeclaration(tag string) JSXProperty {
	for _, field := range r.jsxIntrinsicElements {
		if propertyKey(field.name) != tag {
			continue
		}
		if element := jsxElementType(field.member, make(map[string]bool)); element.Declaration != nil {
			return element
		}
		identifier, _ := field.member.sourceName().(*syntax.Identifier)
		return JSXProperty{Name: tag, Type: field.member.name, Declaration: identifier, SourcePath: field.member.scope.filePath()}
	}
	return JSXProperty{}
}

func jsxElementType(member typeMember, seen map[string]bool) JSXProperty {
	if seen[member.name] {
		return JSXProperty{}
	}
	seen[member.name] = true
	base, arguments := typeReference(member.name)
	for _, argument := range arguments {
		if element := jsxElementType(typeMember{name: argument, scope: member.scope}, seen); element.Declaration != nil {
			return element
		}
	}
	if strings.HasSuffix(base, "Element") {
		for scope := member.scope; scope != nil; scope = scope.parent {
			if alias, known := scope.aliasAt(base); known && alias.object != nil {
				return JSXProperty{Name: base, Type: base, Declaration: alias.object.Name, SourcePath: alias.scope.filePath(), Intrinsic: true}
			}
		}
		if class, origin := member.scope.classType(base); class != nil {
			return JSXProperty{Name: base, Type: base, Declaration: class.Name,
				SourcePath: origin.ambientDeclarationScope(class).filePath(), Intrinsic: true}
		}
	}
	if expanded := member.scope.resolveType(member.name); expanded != member.name && expanded != "object" {
		return jsxElementType(typeMember{name: expanded, scope: member.scope}, seen)
	}
	return JSXProperty{}
}

func (r *Result) JSXAttributes(element *syntax.JSX) ([]JSXProperty, bool) {
	shape, known := r.jsxAttributeShape(element, nil)
	if !known {
		return nil, false
	}
	return jsxPropertyLabels(shape.fields), true
}

func (r *Result) jsxAttributeShape(element *syntax.JSX, caller *scope) (*typeShape, bool) {
	if element.Reference == nil {
		for _, field := range r.jsxIntrinsicElements {
			if propertyKey(field.name) == element.TagName {
				return field.member.record(make(map[aliasReference]bool))
			}
		}
		return nil, false
	}
	parameters, origin := r.localJSXParameters(element)
	if len(parameters) == 0 && caller != nil {
		signature, declaredIn := r.callSignature(element.Reference, caller)
		parameters, origin = signature.parameters, declaredIn
	}
	if len(parameters) == 0 || parameters[0].Rest {
		return nil, false
	}
	parameter := parameters[0]
	if parameter.TypeAnnotation != nil {
		props := typeMember{name: parameter.TypeAnnotation.Name, scope: origin}
		return props.record(make(map[aliasReference]bool))
	}
	if binding, ok := parameter.Name.(*syntax.ObjectBinding); ok {
		shape := &typeShape{}
		for _, element := range binding.Elements {
			field, ok := element.(*syntax.BindingItem)
			if !ok || field.Rest {
				continue
			}
			if name := objectPropertyName(jsxBindingKey(field)); name != "" {
				prop := typeMember{name: typeName(field.TypeAnnotation, "unknown"), scope: origin}
				shape.fields = append(shape.fields, typeField{name: name, member: prop, optional: field.Initializer != nil || strings.HasSuffix(prop.name, "?")})
			}
		}
		return shape, true
	}
	return nil, false
}

func (r *Result) localJSXParameters(element *syntax.JSX) ([]*syntax.Parameter, *scope) {
	var identifier *syntax.Identifier
	switch reference := element.Reference.(type) {
	case *syntax.Identifier:
		identifier = reference
	case *syntax.Member:
		identifier, _ = reference.Property.(*syntax.Identifier)
	}
	if binding := r.Bindings[identifier]; binding != nil {
		switch declaration := binding.Declaration.(type) {
		case *syntax.Function:
			return declaration.Parameters, binding.declaredIn
		case *syntax.Variable:
			switch function := declaration.Initializer.(type) {
			case *syntax.Arrow:
				return function.Parameters, binding.declaredIn
			case *syntax.FunctionValue:
				return function.Parameters, binding.declaredIn
			}
		}
	}
	return nil, nil
}

// JSXRequiredLocalProps returns required props of a locally declared component.
func (r *Result) JSXRequiredLocalProps(element *syntax.JSX) []JSXProperty {
	if parameters, _ := r.localJSXParameters(element); len(parameters) == 0 {
		return nil
	}
	shape, known := r.jsxAttributeShape(element, nil)
	if !known {
		return nil
	}
	var required []JSXProperty
	for _, field := range shape.fields {
		name := propertyKey(field.name)
		if name != "children" && !field.optional && !allowsMissingJSXProperty(field.member) {
			required = append(required, JSXProperty{Name: name, Type: field.member.name})
		}
	}
	return required
}

func jsxBindingKey(field *syntax.BindingItem) syntax.Node {
	if field.PropertyName != nil {
		return field.PropertyName
	}
	return field.Name
}

// JSXAttributeDeclaration identifies the bound key in a local component's props.
func (r *Result) JSXAttributeDeclaration(element *syntax.JSX, name string) JSXProperty {
	if element.Reference == nil {
		if shape, known := r.jsxAttributeShape(element, nil); known {
			if field, found := shape.field(name); found {
				declaration, _ := field.member.sourceName().(*syntax.Identifier)
				label := field.member.boundName(make(map[typeMember]string))
				if field.optional && !allowsMissingJSXProperty(field.member) {
					label += " | undefined"
				}
				return JSXProperty{Name: name, Type: optionalTypeLabel(label), Declaration: declaration,
					SourcePath: field.member.scope.filePath(), Intrinsic: true}
			}
		}
		return JSXProperty{}
	}
	parameters, origin := r.localJSXParameters(element)
	if len(parameters) == 0 {
		return JSXProperty{}
	}
	binding, ok := parameters[0].Name.(*syntax.ObjectBinding)
	if !ok {
		return JSXProperty{}
	}
	for _, element := range binding.Elements {
		if field, ok := element.(*syntax.BindingItem); ok && !field.Rest {
			if key, named := jsxBindingKey(field).(*syntax.Identifier); named && key.Name == name {
				valueType := origin.annotationType(field.TypeAnnotation, "unknown")
				return JSXProperty{Name: name, Type: valueType, Declaration: key}
			}
		}
	}
	return JSXProperty{}
}

func (r *Result) checkJSXAttributes(element *syntax.JSX, origin *scope) {
	shape, known := r.jsxAttributeShape(element, origin)
	provided := make(map[string]bool)
	check := known && element.Reference != nil && !r.skipTypeChecks
	for _, node := range element.Attributes {
		attribute, ok := node.(*syntax.JSXAttribute)
		if !ok {
			r.expression(node, origin)
			continue
		}
		var expected typeMember
		if known {
			if field, found := shape.field(attribute.Name); found {
				expected = field.readType()
			}
		}
		value := attribute.Value
		if container, ok := value.(*syntax.JSXContainer); ok {
			value = container.Expression
		}
		actual := "boolean"
		if value != nil {
			contextual := expected
			if _, object := value.(*syntax.Object); object {
				contextual.name = assertedNonNullType(contextual.name)
			}
			actual = r.expressionInContext(value, origin, false, contextual)
		}
		if !check {
			continue
		}
		if expected.name == "" {
			r.addIssue(attribute, CodeSemanticError, "No parameter named '%s'", attribute.Name)
			continue
		}
		if provided[attribute.Name] {
			r.addIssue(attribute, CodeSemanticError, "Parameter '%s' specified more than once", attribute.Name)
		}
		provided[attribute.Name] = true
		if actual == "unknown" || actual == "any" {
			continue
		}
		// JSX props may contain an array of aliases imported by the component.
		// Compare in its declaring scope, including the optional read suffix.
		compared := expected.comparisonType()
		if r.annotatedAssignable(value, actual, origin, compared) {
			continue
		}
		expected.name = optionalTypeLabel(compared.name)
		location := value
		if location == nil {
			location = attribute
		}
		r.addIssue(location, CodeSemanticError, "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, attribute.Name, expected.name)
		r.nestedTypeMismatch(location, actual, expected.name)
	}
	if check {
		provided["children"] = provided["children"] || len(element.Children) != 0
		for _, field := range shape.fields {
			name := propertyKey(field.name)
			if !provided[name] && !field.optional && !allowsMissingJSXProperty(field.member) {
				r.addIssue(element.Reference, CodeSemanticError, "Missing required argument for parameter '%s'", name)
			}
		}
	}
}

func allowsMissingJSXProperty(member typeMember) bool {
	for _, alternative := range member.unionAlternatives(make(map[aliasReference]bool)) {
		if alternative.name == "undefined" {
			return true
		}
	}
	return false
}

func jsxPropertyLabels(fields []typeField) []JSXProperty {
	var result []JSXProperty
	for _, field := range fields {
		typeName := field.readType().resolvedName(make(map[aliasReference]bool))
		result = append(result, JSXProperty{Name: propertyKey(field.name), Type: optionalTypeLabel(typeName)})
	}
	return result
}
