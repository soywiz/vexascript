package jsemit

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) class(node *syntax.Class) string {
	return e.classWithName(node, "")
}

func (e emitter) namedInitializer(value syntax.Node, name string) string {
	if class, ok := value.(*syntax.Class); ok && class.Name == nil {
		return e.classWithName(class, name)
	}
	return e.expression(value, 0)
}

func (e emitter) classWithName(node *syntax.Class, inferredName string) string {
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
	base := e.analysis.RuntimeBaseName(node)
	factory := e.analysis.BaseFactories[node.ExtendsType]
	if factory != nil {
		base = e.expression(factory, 0)
	}
	decorations := e.classDecorators(node, inferredName, base)
	name := "class"
	if node.Name != nil && decorations.binding == "" {
		name += " " + annotatedName(node, node.Name.Name)
	}
	if base != "" {
		if decorations.state != "" {
			base = decorations.state + ".base"
		}
		name += " extends " + base
	}
	methods := decorations.prelude
	explicitConstructor := false
	for _, member := range node.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			explicitConstructor = true
		}
	}
	hasPrimary := !explicitConstructor && (len(node.PrimaryParameters) > 0 || node.ExtendsArguments != nil && factory == nil)
	init := e.classInitializers(node)
	if hasPrimary {
		constructor := e.primaryConstructor(node, init, decorations)
		if e.blockStatements != nil && node.Name != nil {
			*e.blockStatements = append(*e.blockStatements, emittedStatement{node.Name, constructor})
		}
		methods = append(methods, constructor)
	} else if !explicitConstructor && len(init) > 0 {
		constructor := "constructor() {"
		if e.analysis.RuntimeBaseName(node) != "" {
			constructor = "constructor(...args) {\nsuper(...args);"
		}
		methods = append(methods, constructor+"\n"+strings.Join(init, "\n")+"\n}")
	}
	for memberIndex, member := range node.Members {
		switch member := member.(type) {
		case *syntax.Field:
			if member.Declared {
				continue
			}
			declaration := member.Name.Name
			index, decorated := decorations.indices[member]
			if key := decorations.keys[member]; key != "" {
				declaration = "[" + decorations.state + ".key(" + key + ")]"
			} else if key := decorations.legacyKeys[member]; key != "" {
				declaration = "[" + key + " = " + e.expression(member.ComputedKey, 0) + "]"
			} else if member.ComputedKey != nil {
				declaration = "[" + e.expression(member.ComputedKey, 0) + "]"
			}
			prefix := ""
			if member.Static {
				prefix = "static "
			}
			suffix := ""
			if member.AutoAccessor {
				name := declaration
				declaration = syntax.UnusedIdentifierName(node, "#$$accessor"+strconv.Itoa(memberIndex))
				hidden := decorated && strings.HasPrefix(name, "#")
				key := name
				if hidden {
					key = "[" + decorations.state + ".hidden(" + index + ")]"
				}
				suffix = "\n" + prefix + "get " + key + "() { return this." + declaration + "; }\n" + prefix + "set " + key + "(value) { this." + declaration + " = value; }"
				if hidden {
					suffix += "\n" + prefix + "get " + name + "() { return " + decorations.state + ".descriptor(" + index + ").get.call(this); }"
					suffix += "\n" + prefix + "set " + name + "(value) { " + decorations.state + ".descriptor(" + index + ").set.call(this, value); }"
				}
			}
			declaration = prefix + declaration
			inConstructor := hasPrimary && len(node.PrimaryParameters) > 0 && !member.Static && !member.Computed
			if decorated && !inConstructor {
				value := e.decoratedInitialValue(decorations.state, index, member)
				after := "#" + decorations.state + "After" + index + " = " + decorations.state + ".after(" + index + ", this);"
				if member.Static {
					after = "static { " + decorations.state + ".after(" + index + ", this); }"
				}
				methods = append(methods, declaration+" = "+value+";", after+suffix)
				continue
			}
			if member.Initializer != nil && !inConstructor {
				declaration += " = " + e.expression(member.Initializer, 0)
			}
			methods = append(methods, declaration+";"+suffix)
		case *syntax.Method:
			slot := e.reserveStatement(member)
			code := e.method(member, init, decorations)
			e.recordStatement(slot, code)
			methods = append(methods, code)
		}
	}
	methods = append(methods, e.classDelegates(node)...)
	code := name + " {}"
	if len(methods) != 0 {
		code = name + " {\n" + strings.Join(methods, "\n") + "\n}"
	}
	if len(decorations.calls) > 0 {
		if target := decorations.classicDefault; target != "" {
			return "(() => {\nlet " + target + " = " + code + ";\n" + strings.Join(decorations.calls, "\n") + "\nreturn " + target + ";\n})()"
		}
		if binding := decorations.binding; binding != "" {
			code = "let " + binding + ";\n" + binding + " = " + code + ";"
		} else if decorations.replaceClass {
			code = "let " + annotatedName(node, node.Name.Name) + " = " + code + ";"
		}
		return code + "\n" + strings.Join(decorations.calls, "\n")
	}
	if decorations.state == "" {
		return code
	}
	if binding := decorations.binding; binding != "" {
		code = "{ let " + binding + "; return " + code + "; }"
	}
	decorated := e.decorators.helper + "(" + decorations.arguments + ", " + decorations.state + " => " + code + ")"
	if node.Kind == syntax.ClassExpression {
		return decorated
	}
	return "let " + annotatedName(node, node.Name.Name) + " = " + decorated + ";"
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

func (e emitter) primaryConstructor(node *syntax.Class, init []string, decorations classDecorators) string {
	var body []string
	if e.analysis.RuntimeBaseName(node) != "" {
		body = append(body, "super("+e.callArguments(node.ExtendsType, node.ExtendsArguments)+");")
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
		field, ok := member.(*syntax.Field)
		if !ok || field.Declared || field.Static || field.Computed || len(node.PrimaryParameters) == 0 {
			continue
		}
		if index, decorated := decorations.indices[field]; decorated {
			value := e.decoratedInitialValue(decorations.state, index, field)
			body = append(body, assignProperty(field.Name.Name, value), decorations.state+".after("+index+", this);")
		} else if field.Initializer != nil {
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

func (e emitter) method(node *syntax.Method, init []string, decorations classDecorators) string {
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
		if index, computed := decorations.keys[node]; computed {
			name = "[" + decorations.state + ".key(" + index + ")]"
		} else if key := decorations.legacyKeys[node]; key != "" {
			name = "[" + key + " = " + e.expression(node.ComputedKey, 0) + "]"
		} else {
			name = "[" + e.expression(node.ComputedKey, 0) + "]"
		}
	}
	if node.Operator != "" {
		name = syntax.OperatorRuntimeName(node.Operator, node.Parameters)
	}
	if index, decorated := decorations.indices[node]; decorated && strings.HasPrefix(name, "#") {
		descriptor := decorations.state + ".descriptor(" + index + ")"
		forward := "get " + name + "() { return " + descriptor + ".value; }"
		switch node.Accessor {
		case "get":
			forward = "get " + name + "() { return " + descriptor + ".get.call(this); }"
		case "set":
			forward = "set " + name + "(value) { " + descriptor + ".set.call(this, value); }"
		}
		if node.Static {
			forward = "static " + forward
		}
		return prefix + "[" + decorations.state + ".hidden(" + index + ")](" + e.parameters(node.Parameters) + ") " + e.scopedBlock(node.Body) + "\n" + forward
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
		code := bodyEmitter.mappedStatement(child)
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
