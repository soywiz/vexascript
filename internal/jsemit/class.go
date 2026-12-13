package jsemit

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (e emitter) class(node *syntax.Class) string {
	if annotation := syntax.FindAnnotation(node, "FFILibrary"); annotation != nil {
		code, err := e.foreignLibrary(node, annotation)
		if err != nil && *e.emissionError == nil {
			*e.emissionError = err
		}
		return code
	}
	if annotation := syntax.FindAnnotation(node, "FFIStruct"); annotation != nil {
		code, err := e.foreignStruct(node)
		if err != nil && *e.emissionError == nil {
			*e.emissionError = err
		}
		return code
	}
	if node.Declared {
		return ""
	}
	name := "class " + annotatedName(node, node.Name.Name)
	if base := e.analysis.RuntimeBaseName(node); base != "" {
		name += " extends " + base
	}
	var methods []string
	explicitConstructor := false
	for _, member := range node.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			explicitConstructor = true
		}
	}
	hasPrimary := !explicitConstructor && (len(node.PrimaryParameters) > 0 || node.ExtendsArguments != nil)
	init := e.classInitializers(node)
	if hasPrimary {
		methods = append(methods, e.primaryConstructor(node, init))
	} else if !explicitConstructor && len(init) > 0 {
		constructor := "constructor() {"
		if e.analysis.RuntimeBaseName(node) != "" {
			constructor = "constructor(...args) {\nsuper(...args);"
		}
		methods = append(methods, constructor+"\n"+strings.Join(init, "\n")+"\n}")
	}
	for _, member := range node.Members {
		switch member := member.(type) {
		case *syntax.Field:
			if member.Declared {
				continue
			}
			declaration := member.Name.Name
			if member.Static {
				declaration = "static " + declaration
			}
			if member.Initializer != nil && (!hasPrimary || member.Static) {
				declaration += " = " + e.expression(member.Initializer, 0)
			}
			methods = append(methods, declaration+";")
		case *syntax.Method:
			methods = append(methods, e.method(member, init))
		}
	}
	methods = append(methods, e.classDelegates(node)...)
	if len(methods) == 0 {
		return name + " {}"
	}
	return name + " {\n" + strings.Join(methods, "\n") + "\n}"
}

func (e emitter) classDelegates(class *syntax.Class) []string {
	if len(class.Delegates) == 0 {
		return nil
	}
	existing := make(map[string]bool)
	for _, member := range class.Members {
		switch member := member.(type) {
		case *syntax.Field:
			existing[member.Name.Name] = true
		case *syntax.Method:
			existing[member.Name.Name] = true
		}
	}
	var members []string
	for _, delegate := range class.Delegates {
		declaration := e.analysis.Interface(delegate.TypeAnnotation.Name)
		if declaration == nil {
			continue
		}
		target := e.classDelegateTarget(delegate.Expression)
		for _, member := range declaration.Members {
			switch member := member.(type) {
			case *syntax.InterfaceProperty:
				name := member.Name.Name
				if !existing[name] {
					members = append(members, "get "+name+"() { return "+target+"."+name+"; }")
					existing[name] = true
				}
			case *syntax.InterfaceMethod:
				name := member.Name.Name
				if !existing[name] {
					args := make([]string, len(member.Parameters))
					for i, parameter := range member.Parameters {
						args[i] = e.binding(parameter.Name)
					}
					members = append(members, name+"("+e.parameters(member.Parameters)+") { return "+
						target+"."+name+"("+strings.Join(args, ", ")+"); }")
					existing[name] = true
				}
			}
		}
	}
	return members
}

func (e emitter) classDelegateTarget(expression syntax.Node) string {
	if object, ok := expression.(*syntax.Object); ok && len(object.Properties) == 1 {
		if property, ok := object.Properties[0].(*syntax.ObjectEntry); ok && property.Shorthand {
			expression = property.Value
		}
	}
	value := e.expression(expression, 15)
	switch expression.(type) {
	case *syntax.Arrow, *syntax.FunctionValue:
		return "(" + value + ")()"
	default:
		return value
	}
}

func (e emitter) classInitializers(node *syntax.Class) []string {
	var lines []string
	for _, init := range node.InitBlocks {
		for _, statement := range init.Body.Body {
			if code := e.statement(statement); code != "" {
				lines = append(lines, code)
			}
		}
	}
	return lines
}

func (e emitter) primaryConstructor(node *syntax.Class, init []string) string {
	var body []string
	if e.analysis.RuntimeBaseName(node) != "" {
		body = append(body, "super("+e.arguments(node.ExtendsArguments)+");")
	}
	var parameters []string
	for _, param := range node.PrimaryParameters {
		name := param.Name.Name
		declaration := name
		if param.DefaultValue != nil {
			declaration += " = " + e.expression(param.DefaultValue, 0)
		}
		parameters = append(parameters, declaration)
		body = append(body, assignProperty(name, name))
	}
	for _, member := range node.Members {
		if field, ok := member.(*syntax.Field); ok && !field.Declared && !field.Static && field.Initializer != nil {
			body = append(body, assignProperty(field.Name.Name, e.expression(field.Initializer, 0)))
		}
	}

	body = append(body, init...)
	start := "constructor(" + strings.Join(parameters, ", ") + ") {"
	if e.reemitStaticDependency {
		if len(body) == 0 {
			return start + "}"
		}
		return start + "\n" + strings.Join(body, "\n") + "\n}"
	}
	if len(body) == 0 {
		return start + " }"
	}
	return start + " " + strings.Join(body, " ") + " }"
}

func assignProperty(name, value string) string { return "this." + name + " = " + value + ";" }

func (e emitter) method(node *syntax.Method, init []string) string {
	prefix := ""
	if node.Static {
		prefix = "static "
	}
	if node.Async || node.Sync {
		prefix += "async "
	}
	if node.Generator {
		prefix += "*"
	}
	if node.Accessor != "" {
		prefix += node.Accessor + " "
	}
	name := node.Name.Name
	if node.Computed {
		name = "[" + e.expression(node.ComputedKey, 0) + "]"
	}
	if node.Operator != "" {
		name = syntax.OperatorRuntimeName(node.Operator, node.Parameters)
	}
	start := prefix + name + "(" + e.parameters(node.Parameters) + ") "
	if node.Name.Name != "constructor" {
		return start + e.scopedBlock(node.Body)
	}
	lines := make([]string, 0, len(node.Parameters)+len(node.Body.Body))
	for _, param := range node.Parameters {
		if param.AccessModifier != "" || param.Readonly {
			if id, ok := param.Name.(*syntax.Identifier); ok {
				lines = append(lines, assignProperty(id.Name, id.Name))
			}
		}
	}
	lines = append(lines, init...)
	bodyEmitter := e.withOptionalAssignmentScope()
	for i, child := range node.Body.Body {
		code := bodyEmitter.statement(child)
		if i == 0 && len(lines) > 0 && strings.HasPrefix(code, "super(") {
			lines = append([]string{code}, lines...)
		} else {
			lines = append(lines, code)
		}
	}
	if declaration := bodyEmitter.optionalAssignmentDeclaration(); declaration != "" {
		insert := 0
		if len(lines) > 0 && strings.HasPrefix(lines[0], "super(") {
			insert = 1
		}
		lines = slices.Insert(lines, insert, declaration)
	}
	if len(lines) == 0 {
		return start + "{}"
	}
	return start + "{\n" + strings.Join(lines, "\n") + "\n}"
}
