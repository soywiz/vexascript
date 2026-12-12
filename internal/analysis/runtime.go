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
	construct        bool
	call             bool
	instance         bool
	emptyConstructor *syntax.InterfaceMethod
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
						if signature.emptyConstructor == nil && strings.HasPrefix(returnType, className+"<") {
							signature.emptyConstructor = emptyRuntimeConstructor(member)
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
			}
			binding.Kind = "class"
		}
		globals.names[name] = binding
	}
	for _, name := range []string{"console", "globalThis", "setTimeout", "clearTimeout", "setInterval", "clearInterval"} {
		globals.names[name] = &Binding{Type: "any"}
	}
	globals.names["int"] = &Binding{Type: "int", Kind: "function"}
	return globals
})

func emptyRuntimeConstructor(declaration string) *syntax.InterfaceMethod {
	program, err := syntax.Parse("interface Constructor { "+declaration+"\n}", lexer.Options{TypeScript: true})
	if err != nil {
		return nil
	}
	members := program.Body[0].(*syntax.Interface).Members
	if len(members) == 0 {
		return nil
	}
	constructor, ok := members[0].(*syntax.InterfaceMethod)
	if !ok || constructor.ReturnType == nil || slices.ContainsFunc(constructor.Parameters, func(parameter *syntax.Parameter) bool {
		return !parameter.Optional && !parameter.Rest && parameter.DefaultValue == nil
	}) {
		return nil
	}
	return constructor
}

func runtimeConstructorType(binding *Binding, typeArguments []*syntax.Identifier, provided int, fallback string, s *scope) string {
	if binding == nil || binding.constructor == nil {
		return fallback
	}
	if provided == 0 {
		constructor := binding.constructor
		arguments := make(map[string]string, len(constructor.TypeParameters))
		for i, parameter := range constructor.TypeParameters {
			argument := typeName(parameter.DefaultType, "any")
			if i < len(typeArguments) {
				argument = s.annotationType(typeArguments[i], "any")
			}
			arguments[parameter.Name.Name] = argument
		}
		return substituteTypeNames(constructor.ReturnType.Name, arguments)
	}
	if len(typeArguments) == 0 {
		return fallback
	}
	arguments := make([]string, len(typeArguments))
	for index, argument := range typeArguments {
		arguments[index] = s.annotationType(argument, "any")
	}
	return binding.Type + "<" + strings.Join(arguments, ", ") + ">"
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
