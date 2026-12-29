package analysis

import (
	"encoding/json"
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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
		signature := constructors[declared]
		binding := &Binding{Type: "any", runtimeType: declared, runtimeInstance: signature.construct && signature.instance}
		if primitiveBox(declared) != "" {
			binding.Type = declared
		}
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
	// Read the same structural globals used for editor labels. A project
	// library or local declaration can still shadow the built-in binding.
	const variableKind = 6 // LSP CompletionItemKind.Variable
	var symbols []struct {
		Label, Type string
		Kind        int
	}
	if err := json.Unmarshal(vexascript.StandardCompletionSymbols, &symbols); err != nil {
		panic(err)
	}
	for _, symbol := range symbols {
		if symbol.Kind == variableKind && strings.HasPrefix(symbol.Type, "{") {
			member := typeMember{name: symbol.Type, scope: globals}
			member.shape, _ = member.record(make(map[aliasReference]bool))
			globals.names[symbol.Label] = &Binding{Type: symbol.Type, member: member}
		}
	}
	for _, name := range []string{"globalThis", "setTimeout", "clearTimeout", "setInterval", "clearInterval"} {
		globals.names[name] = &Binding{Type: "any"}
	}
	globals.names["int"] = &Binding{Type: "int", Kind: "function"}
	for name := range vexascript.HostIntrinsics {
		globals.names[name] = &Binding{Type: "string", Kind: "function"}
	}
	for _, name := range []string{"Partial", "Required", "Readonly", "Pick", "Omit", "Exclude", "Extract", "NonNullable", "Parameters", "ReturnType"} {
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
	for _, declaration := range runtimeInterfaceDeclarations("ImportMeta") {
		globals.setAlias(declaration.Name.Name, interfaceAlias(declaration, globals))
	}
	registerStandardNamespaces(globals)
	return globals
})

// PrepareStandardRuntime initializes built-in declarations before module analysis.
func PrepareStandardRuntime() {
	standardGlobals()
}

func runtimeCallSignature(name string) genericSignature {
	var signature genericSignature
	for _, declaration := range runtimeInterfaceDeclarations(name) {
		for _, node := range declaration.Members {
			if method, ok := node.(*syntax.InterfaceMethod); ok && method.Name.Name == "call" {
				if signature.returnType != nil {
					return genericSignature{}
				}
				signature = genericSignatureOf(method)
			}
		}
	}
	return signature
}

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
			globals.registerNamespace(namespace, true)
		}
	}
}

var standardArrayFrom = sync.OnceValue(func() [2]*syntax.InterfaceMethod {
	var methods [2]*syntax.InterfaceMethod
	for _, fragment := range strings.Split(vexascript.ECMAScriptDeclarations, "\ninterface ArrayConstructor {")[1:] {
		body, _, found := strings.Cut(fragment, "\n}")
		if !found {
			continue
		}
		for line := range strings.SplitSeq(body, "\n") {
			declaration := strings.TrimSpace(line)
			if !strings.HasPrefix(declaration, "from<") {
				continue
			}
			program, err := syntax.Parse("interface ArrayConstructor { "+declaration+" }", lexer.Options{TypeScript: true})
			if err != nil || len(program.Body) == 0 {
				continue
			}
			members := program.Body[0].(*syntax.Interface).Members
			if len(members) == 1 {
				if method, ok := members[0].(*syntax.InterfaceMethod); ok {
					if len(method.Parameters) == 1 {
						methods[0] = method
					} else {
						methods[1] = method
					}
				}
			}
		}
	}
	return methods
})

func (r *Result) arrayFromSignature(call *syntax.Call) (genericSignature, bool) {
	member, ok := call.Callee.(*syntax.Member)
	if !ok || member.Computed {
		return genericSignature{}, false
	}
	name, property := member.Property.(*syntax.Identifier)
	receiver, object := member.Object.(*syntax.Identifier)
	if !property || !object || name.Name != "from" || r.Bindings[receiver] != standardGlobals().names["Array"] {
		return genericSignature{}, false
	}
	index := 0
	if len(call.Args) > 1 {
		index = 1
	}
	if method := standardArrayFrom()[index]; method != nil {
		return genericSignatureOf(method), true
	}
	return genericSignature{}, false
}

func (r *Result) arrayFromArguments(call *syntax.Call, signature genericSignature, origin *scope, arguments map[string]typeMember) {
	if len(call.Args) == 0 || len(signature.typeParameters) == 0 {
		return
	}
	name := signature.typeParameters[0].Name.Name
	if arguments[name].scope == nil {
		if element := r.arrayFromElement(call.Args[0], origin); element != "" {
			arguments[name] = typeMember{name: element, scope: origin}
		}
	}
	if len(call.Args) > 1 && len(signature.typeParameters) > 1 {
		mapper := r.inferenceType(call.Args[1], origin)
		if callback, known := callableValueSignature(mapper); known {
			result := callback.returnType.Name
			if result != "unknown" && result != "any" {
				name := signature.typeParameters[1].Name.Name
				inferCallArgument(name, typeMember{name: result, scope: mapper.scope}, arguments)
			}
		}
	}
}

func (r *Result) arrayFromElement(input syntax.Node, origin *scope) string {
	value := r.inferenceType(input, origin)
	element, _ := iterableElement(value.name)
	if array, literal := input.(*syntax.Array); literal && len(array.Elements) > 0 {
		names := make([]string, 0, len(array.Elements))
		for _, child := range array.Elements {
			if _, spread := child.(*syntax.Spread); spread {
				return element
			}
			names = append(names, r.Types[child])
		}
		element = joinedTypeUnion(names)
	}
	return element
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
	if len(values) > 0 || len(typeArguments) > 0 && len(constructor.TypeParameters) == 0 {
		constructor = binding.valueConstructor
		if constructor == nil {
			if len(typeArguments) == 0 {
				return fallback
			}
			arguments := make([]string, len(typeArguments))
			for i, argument := range typeArguments {
				arguments[i] = runtimeTypeArgument(s.scopedArgument(argument.Name, make(map[aliasReference]bool)))
			}
			return binding.Type + "<" + strings.Join(arguments, ", ") + ">"
		}
	}
	arguments := make(map[string]string, len(constructor.TypeParameters))
	for i, parameter := range constructor.TypeParameters {
		name := parameter.Name.Name
		arguments[name] = ""
		if i < len(typeArguments) {
			arguments[name] = runtimeTypeArgument(s.scopedArgument(typeArguments[i].Name, make(map[aliasReference]bool)))
		}
	}
	if len(typeArguments) == 0 {
		for i, value := range values[:min(len(values), len(constructor.Parameters))] {
			if annotation := constructor.Parameters[i].TypeAnnotation; annotation != nil {
				r.inferRuntimeArgument(annotation.Name, value, r.Types[value], arguments, s)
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

func runtimeTypeArgument(member typeMember) string {
	if member.scope == nil {
		return member.name
	}
	base, _ := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		if alias, found := owner.aliasAt(base); found {
			if alias.object != nil {
				return member.name
			}
			break
		}
	}
	return member.resolvedName(make(map[aliasReference]bool))
}

func (r *Result) inferRuntimeArgument(pattern string, expression syntax.Node, actual string, arguments map[string]string, origin *scope) {
	for _, option := range splitTypeList(pattern, '|') {
		if element, _, expectedArray := arrayType(option); expectedArray {
			if literal, ok := expression.(*syntax.Array); ok {
				for _, child := range literal.Elements {
					if spread, ok := child.(*syntax.Spread); ok {
						value := r.inferenceType(spread.Argument, origin)
						if items, tuple := tupleElements(runtimeTypeArgument(value)); tuple {
							for _, item := range items {
								r.inferRuntimeArgument(element, nil, item, arguments, value.scope)
							}
						} else {
							r.inferRuntimeArgument(element, nil, r.arraySpreadElement(spread, origin), arguments, origin)
						}
						continue
					}
					r.inferRuntimeArgument(element, child, r.Types[child], arguments, origin)
				}
			} else if from, _, actualArray := arrayType(actual); actualArray {
				var mappedTuple *syntax.Array
				if _, tuple := tupleElements(element); tuple {
					mappedTuple = r.tupleArrayCallback(expression, origin)
				}
				if mappedTuple != nil {
					r.inferRuntimeArgument(element, mappedTuple, from, arguments, origin)
				} else {
					r.inferRuntimeArgument(element, nil, from, arguments, origin)
				}
			}
			return
		}
	}
	if parts, expectedTuple := tupleElements(strings.TrimPrefix(pattern, "readonly ")); expectedTuple {
		if literal, ok := expression.(*syntax.Array); ok && len(literal.Elements) == len(parts) {
			for i, item := range literal.Elements {
				r.inferRuntimeArgument(parts[i], item, runtimeTypeArgument(r.inferenceType(item, origin)), arguments, origin)
			}
		} else if actualParts, actualTuple := tupleElements(strings.TrimPrefix(actual, "readonly ")); actualTuple && len(actualParts) == len(parts) {
			for i, part := range actualParts {
				r.inferRuntimeArgument(parts[i], nil, part, arguments, origin)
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

// A callback that supplies an array call's element type can also supply the
// tuple positions of that element when a consumer expects an array of tuples.
func (r *Result) tupleArrayCallback(expression syntax.Node, origin *scope) *syntax.Array {
	call, ok := expression.(*syntax.Call)
	if !ok {
		return nil
	}
	signature, _ := r.callSignature(call.Callee, origin)
	if signature.returnType == nil || len(signature.typeParameters) == 0 {
		return nil
	}
	element, _, array := arrayType(signature.returnType.Name)
	if !array || !slices.ContainsFunc(signature.typeParameters, func(parameter *syntax.TypeParameter) bool {
		return parameter.Name.Name == element
	}) {
		return nil
	}
	for index, argument := range call.Args {
		callback, ok := argument.(*syntax.Arrow)
		if !ok || callback.ReturnType != nil || callback.Async || callback.Sync {
			continue
		}
		parameter := callParameter(signature.parameters, argument, index)
		if parameter == nil || parameter.TypeAnnotation == nil {
			continue
		}
		_, returns, callable := functionTypeParts(parameter.TypeAnnotation.Name)
		if !callable || returns != element {
			continue
		}
		if tuple, ok := callback.Body.(*syntax.Array); ok && !slices.ContainsFunc(tuple.Elements, func(element syntax.Node) bool {
			_, spread := element.(*syntax.Spread)
			return spread
		}) {
			return tuple
		}
	}
	return nil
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
