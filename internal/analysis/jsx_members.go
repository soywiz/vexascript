package analysis

import "github.com/soywiz/vexascript/internal/syntax"

type JSXProperty struct {
	Name        string
	Type        string
	Declaration *syntax.Identifier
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
	if shape, known := interfaceShape(declaration, origin, make(map[aliasReference]bool)); known {
		r.jsxIntrinsicElements = append(r.jsxIntrinsicElements, shape.fields...)
	}
}

func (r *Result) JSXIntrinsicElements() []JSXProperty {
	return jsxPropertyLabels(r.jsxIntrinsicElements)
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
	function, origin := r.localJSXComponent(element)
	var parameters []*syntax.Parameter
	if function != nil {
		parameters = function.Parameters
	} else {
		origin = caller
	}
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
				shape.fields = append(shape.fields, typeField{name: name, member: prop, optional: field.Initializer != nil})
			}
		}
		return shape, true
	}
	return nil, false
}

func (r *Result) localJSXComponent(element *syntax.JSX) (*syntax.Function, *scope) {
	var identifier *syntax.Identifier
	switch reference := element.Reference.(type) {
	case *syntax.Identifier:
		identifier = reference
	case *syntax.Member:
		identifier, _ = reference.Property.(*syntax.Identifier)
	}
	if binding := r.Bindings[identifier]; binding != nil {
		if function, ok := binding.Declaration.(*syntax.Function); ok {
			return function, binding.declaredIn
		}
	}
	return nil, nil
}

func jsxBindingKey(field *syntax.BindingItem) syntax.Node {
	if field.PropertyName != nil {
		return field.PropertyName
	}
	return field.Name
}

// JSXAttributeDeclaration identifies the bound key in a local component's props.
func (r *Result) JSXAttributeDeclaration(element *syntax.JSX, name string) JSXProperty {
	function, origin := r.localJSXComponent(element)
	if function == nil || len(function.Parameters) == 0 {
		return JSXProperty{}
	}
	binding, ok := function.Parameters[0].Name.(*syntax.ObjectBinding)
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
			actual = r.expressionInContext(value, origin, false, expected)
		}
		if !check {
			continue
		}
		if expected.name == "" {
			r.addIssue(attribute, "MYL2000", "No parameter named '%s'", attribute.Name)
			continue
		}
		if provided[attribute.Name] {
			r.addIssue(attribute, "MYL2000", "Parameter '%s' specified more than once", attribute.Name)
		}
		provided[attribute.Name] = true
		if actual == "unknown" || actual == "any" || r.annotatedAssignable(value, actual, origin, expected) {
			continue
		}
		location := value
		if location == nil {
			location = attribute
		}
		r.addIssue(location, "MYL2000", "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, attribute.Name, expected.name)
		r.nestedTypeMismatch(location, actual, expected.name)
	}
	if check {
		provided["children"] = provided["children"] || len(element.Children) != 0
		for _, field := range shape.fields {
			name := propertyKey(field.name)
			if !provided[name] && !field.optional && !allowsMissingJSXProperty(field.member) {
				r.addIssue(element.Reference, "MYL2000", "Missing required argument for parameter '%s'", name)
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
