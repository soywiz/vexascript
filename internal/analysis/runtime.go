package analysis

import (
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type callSignatures struct {
	construct          bool
	call               bool
	instance           bool
	emptyConstructor   *syntax.InterfaceMethod
	valueConstructor   *syntax.InterfaceMethod
	promiseConstructor *syntax.InterfaceMethod
}

var standardGlobals = sync.OnceValue(func() *scope {
	// Use the checked-in declaration source that feeds the TypeScript compiler.
	// Constructor interface fragments can be merged across its library sections.
	constructors := make(map[string]callSignatures)
	var globalTypes = make(map[string]string)
	currentInterface := ""
	for line := range strings.SplitSeq(vexascript.ECMAScriptDeclarations, "\n") {
		if header, ok := strings.CutPrefix(line, "interface "); ok {
			currentInterface = declarationWord(header)
			continue
		}
		if currentInterface != "" {
			if strings.HasPrefix(line, "}") {
				currentInterface = ""
			} else {
				member := strings.TrimSpace(line)
				signature := constructors[currentInterface]
				if strings.HasPrefix(member, "new ") || strings.HasPrefix(member, "new(") {
					signature.construct = true
					if split := strings.LastIndex(member, "):"); split >= 0 {
						returnType := strings.TrimSpace(member[split+2:])
						result := declarationWord(returnType)
						className := strings.TrimSuffix(currentInterface, "Constructor")
						signature.instance = signature.instance || result == className
						if (signature.emptyConstructor == nil || signature.valueConstructor == nil) && strings.HasPrefix(returnType, className+"<") {
							signature.addConstructor(member, className == "Promise")
						}
					}
				}
				if strings.HasPrefix(member, "(") || strings.HasPrefix(member, "<") {
					signature.call = true
				}
				constructors[currentInterface] = signature
			}
			continue
		}
		if declaration, ok := strings.CutPrefix(line, "declare "); ok {
			kind, declaration, _ := strings.Cut(declaration, " ")
			switch kind {
			case "var", "const":
				name, annotation, _ := strings.Cut(declaration, ":")
				globalTypes[strings.TrimSpace(name)] = declarationWord(strings.TrimSpace(annotation))
			case "function", "namespace", "class":
				globalTypes[declarationWord(declaration)] = ""
			}
		}
	}

	globals := &scope{names: make(map[string]*Binding, len(globalTypes))}
	for name, declared := range globalTypes {
		binding := &Binding{Type: "any"}
		signature := constructors[declared]
		if signature.construct && !signature.call {
			if signature.instance {
				binding.Type = name
				binding.constructor = signature.emptyConstructor
				binding.valueConstructor = signature.valueConstructor
				if signature.promiseConstructor != nil {
					binding.constructor = signature.promiseConstructor
				}
			}
			binding.Kind = "class"
		}
		globals.names[name] = binding
	}
	for _, name := range []string{"console", "globalThis", "setTimeout", "clearTimeout", "setInterval", "clearInterval"} {
		globals.names[name] = &Binding{Type: "any"}
	}
	globals.names["int"] = &Binding{Type: "int", Kind: "function"}
	for _, name := range []string{"Partial", "Required", "Readonly", "Exclude", "Extract", "NonNullable", "Parameters", "ReturnType"} {
		header := "type " + name + "<"
		_, body, found := strings.Cut(vexascript.ECMAScriptDeclarations, "\n"+header)
		if !found {
			continue
		}
		declaration := header + body
		end := topLevelTypeIndex(declaration, ";")
		if end < 0 {
			continue
		}
		program, err := syntax.Parse(declaration[:end+1], lexer.Options{TypeScript: true})
		if err == nil && len(program.Body) == 1 {
			if alias, ok := program.Body[0].(*syntax.TypeAlias); ok {
				globals.defineAlias(name, alias)
			}
		}
	}
	registerStandardNamespaces(globals)
	return globals
})

func registerStandardNamespaces(globals *scope) {
	const header = "\ndeclare namespace "
	for _, fragment := range strings.Split(vexascript.ECMAScriptDeclarations, header)[1:] {
		declaration, _, found := strings.Cut(fragment, "\n}")
		if !found {
			continue
		}
		program, err := syntax.Parse(header+declaration+"\n}", lexer.Options{TypeScript: true})
		if err != nil || len(program.Body) != 1 {
			continue
		}
		if namespace, ok := program.Body[0].(*syntax.Namespace); ok {
			globals.registerNamespace(namespace)
		}
	}
}

var standardTypeNames = sync.OnceValue(func() map[string]bool {
	return declarationTypeNames(vexascript.ECMAScriptDeclarations, vexascript.RuntimeDeclarations)
})

var domTypeNames = sync.OnceValue(func() map[string]bool {
	return declarationTypeNames(vexascript.DOMDeclarations)
})

func declarationTypeNames(sources ...string) map[string]bool {
	names := make(map[string]bool)
	for _, source := range sources {
		for line := range strings.SplitSeq(source, "\n") {
			line = strings.TrimPrefix(line, "declare ")
			kind, declaration, _ := strings.Cut(line, " ")
			switch kind {
			case "interface", "type", "class", "enum":
				names[declarationWord(declaration)] = true
			}
		}
	}
	return names
}

func (signature *callSignatures) addConstructor(declaration string, promise bool) {
	program, err := syntax.Parse("interface Constructor { "+declaration+"\n}", lexer.Options{TypeScript: true})
	if err != nil {
		return
	}
	members := program.Body[0].(*syntax.Interface).Members
	if len(members) == 0 {
		return
	}
	constructor, ok := members[0].(*syntax.InterfaceMethod)
	if !ok || constructor.ReturnType == nil {
		return
	}
	if promise {
		signature.promiseConstructor = constructor
		return
	}
	if signature.emptyConstructor == nil && !slices.ContainsFunc(constructor.Parameters, func(parameter *syntax.Parameter) bool {
		return !parameter.Optional && !parameter.Rest && parameter.DefaultValue == nil
	}) {
		signature.emptyConstructor = constructor
	}
	if signature.valueConstructor == nil && len(constructor.TypeParameters) > 0 && len(constructor.Parameters) > 0 {
		if annotation := constructor.Parameters[0].TypeAnnotation; annotation != nil {
			for _, option := range splitTypeList(annotation.Name, '|') {
				if _, _, array := arrayType(option); array {
					signature.valueConstructor = constructor
					break
				}
			}
		}
	}
}

func (r *Result) runtimeConstructorType(binding *Binding, typeArguments []*syntax.Identifier, values []syntax.Node, fallback string, s *scope) string {
	if binding == nil || binding.constructor == nil {
		return fallback
	}
	constructor := binding.constructor
	if len(values) > 0 {
		constructor = binding.valueConstructor
		if constructor == nil {
			if len(typeArguments) == 0 {
				return fallback
			}
			arguments := make([]string, len(typeArguments))
			for i, argument := range typeArguments {
				arguments[i] = s.annotationType(argument, "any")
			}
			return binding.Type + "<" + strings.Join(arguments, ", ") + ">"
		}
	}
	arguments := make(map[string]string, len(constructor.TypeParameters))
	for i, parameter := range constructor.TypeParameters {
		name := parameter.Name.Name
		arguments[name] = ""
		if i < len(typeArguments) {
			arguments[name] = s.annotationType(typeArguments[i], "any")
		}
	}
	if len(typeArguments) == 0 {
		for i, value := range values[:min(len(values), len(constructor.Parameters))] {
			if annotation := constructor.Parameters[i].TypeAnnotation; annotation != nil {
				r.inferRuntimeArgument(annotation.Name, value, r.Types[value], arguments)
			}
		}
	}
	for _, parameter := range constructor.TypeParameters {
		if name := parameter.Name.Name; arguments[name] == "" {
			arguments[name] = typeName(parameter.DefaultType, "any")
		}
	}
	return substituteTypeNames(constructor.ReturnType.Name, arguments)
}

func (r *Result) inferRuntimeArgument(pattern string, expression syntax.Node, actual string, arguments map[string]string) {
	for _, option := range splitTypeList(pattern, '|') {
		if element, _, expectedArray := arrayType(option); expectedArray {
			if literal, ok := expression.(*syntax.Array); ok {
				for _, child := range literal.Elements {
					r.inferRuntimeArgument(element, child, r.Types[child], arguments)
				}
			} else if from, _, actualArray := arrayType(actual); actualArray {
				r.inferRuntimeArgument(element, nil, from, arguments)
			}
			return
		}
	}
	if parts, expectedTuple := tupleElements(strings.TrimPrefix(pattern, "readonly ")); expectedTuple {
		if literal, ok := expression.(*syntax.Array); ok && len(literal.Elements) == len(parts) {
			for i, item := range literal.Elements {
				r.inferRuntimeArgument(parts[i], item, r.Types[item], arguments)
			}
		} else if actualParts, actualTuple := tupleElements(strings.TrimPrefix(actual, "readonly ")); actualTuple && len(actualParts) == len(parts) {
			for i, part := range actualParts {
				r.inferRuntimeArgument(parts[i], nil, part, arguments)
			}
		}
		return
	}
	if prior, parameter := arguments[pattern]; parameter && actual != "" {
		switch {
		case prior == "any" || actual == "any":
			arguments[pattern] = "any"
		case prior == "", r.expressionAssignable(nil, prior, actual):
			arguments[pattern] = actual
		case !r.expressionAssignable(nil, actual, prior):
			arguments[pattern] = "any"
		}
	}
}

func declarationWord(text string) string {
	end := strings.IndexFunc(text, func(r rune) bool {
		return strings.ContainsRune(" .:;<({\t\r", r)
	})
	if end < 0 {
		return text
	}
	return text[:end]
}
