package analysis

import "github.com/soywiz/vexascript/internal/syntax"

type JSXProperty struct {
	Name string
	Type string
}

func (r *Result) collectJSXIntrinsicElements(namespace *syntax.Namespace, origin *scope) {
	if len(namespace.Names) != 1 || namespace.Names[0].Name != "JSX" {
		return
	}
	for _, statement := range namespace.Body.Body {
		if declared, ok := declaration(statement).(*syntax.Interface); ok && declared.Name.Name == "IntrinsicElements" {
			if shape, known := interfaceShape(declared, origin, make(map[aliasReference]bool)); known {
				r.jsxIntrinsicElements = append(r.jsxIntrinsicElements, shape.fields...)
			}
		}
	}
}

func (r *Result) JSXIntrinsicElements() []JSXProperty {
	return jsxPropertyLabels(r.jsxIntrinsicElements)
}

func (r *Result) JSXAttributes(element *syntax.JSX) ([]JSXProperty, bool) {
	var props typeMember
	if element.Reference == nil {
		for _, field := range r.jsxIntrinsicElements {
			if propertyKey(field.name) == element.TagName {
				props = field.member
				break
			}
		}
	} else {
		var identifier *syntax.Identifier
		switch reference := element.Reference.(type) {
		case *syntax.Identifier:
			identifier = reference
		case *syntax.Member:
			identifier, _ = reference.Property.(*syntax.Identifier)
		}
		if binding := r.Bindings[identifier]; binding != nil {
			if component, ok := binding.Declaration.(*syntax.Function); ok && len(component.Parameters) > 0 {
				props = typeMember{name: typeName(component.Parameters[0].TypeAnnotation, ""), scope: binding.declaredIn}
			}
		}
	}
	if shape, known := props.record(make(map[aliasReference]bool)); known {
		return jsxPropertyLabels(shape.fields), true
	}
	return nil, false
}

func jsxPropertyLabels(fields []typeField) []JSXProperty {
	var result []JSXProperty
	for _, field := range fields {
		typeName := field.readType().resolvedName(make(map[aliasReference]bool))
		result = append(result, JSXProperty{propertyKey(field.name), optionalTypeLabel(typeName)})
	}
	return result
}
