package analysis

import (
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var runtimeInterfaces sync.Map
var runtimeDeclarationLocations sync.Map

type RuntimeDeclarationLocation struct {
	FileName string
	Range    lexer.Range
	Comments []lexer.Comment
}

func runtimeInterfaceDeclarations(name string) []*syntax.Interface {
	if cached, found := runtimeInterfaces.Load(name); found {
		return cached.([]*syntax.Interface)
	}
	sources := []struct{ fileName, text string }{
		{"es2025.d.ts", vexascript.ECMAScriptDeclarations},
		{"dom.d.ts", vexascript.DOMDeclarations},
	}
	var interfaces []*syntax.Interface
	prefix := "\ninterface " + name
	for _, source := range sources {
		for cursor := 0; cursor < len(source.text); {
			index := strings.Index(source.text[cursor:], prefix)
			if index < 0 {
				break
			}
			start := cursor + index + 1
			cursor += index + len(prefix)
			part := source.text[cursor:]
			if !strings.HasPrefix(part, " ") && !strings.HasPrefix(part, "<") {
				continue
			}
			end := strings.Index(part, "\n}")
			if end < 0 {
				continue
			}
			program := syntax.ParseDeclarations(source.text[start : cursor+end+2])
			if program != nil && len(program.Body) == 1 {
				if declaration, ok := program.Body[0].(*syntax.Interface); ok {
					interfaces = append(interfaces, declaration)
					registerRuntimeMemberLocations(source.fileName, source.text[:start], declaration)
				}
			}
		}
	}
	if len(interfaces) > 0 {
		runtimeInterfaces.Store(name, interfaces)
	}
	return interfaces
}

func registerRuntimeMemberLocations(fileName, prefix string, declaration *syntax.Interface) {
	line := strings.Count(prefix, "\n")
	offset := 0
	for _, character := range prefix {
		offset += utf16.RuneLen(character)
	}
	register := func(name *syntax.Identifier, comments []lexer.Comment) {
		span := name.Range
		span.Start.Line += line
		span.End.Line += line
		span.Start.Offset += offset
		span.End.Offset += offset
		runtimeDeclarationLocations.Store(name, RuntimeDeclarationLocation{FileName: fileName, Range: span, Comments: comments})
	}
	register(declaration.Name, nil)
	for _, member := range declaration.Members {
		switch member := member.(type) {
		case *syntax.InterfaceMethod:
			register(member.Name, member.Comments)
		case *syntax.InterfaceProperty:
			register(member.Name, member.Comments)
		}
	}
}

// RuntimeTypeDeclaration finds a standard interface used in a type reference.
func (r *Result) RuntimeTypeDeclaration(name string, offset int) (RuntimeDeclarationLocation, bool) {
	for scope := r.lexicalScope(offset); scope != nil; scope = scope.parent {
		if _, exists := scope.aliases[name]; exists || scope.classDeclarations[name] != nil || scope.importedType(name).Declaration != nil {
			return RuntimeDeclarationLocation{}, false
		}
	}
	if !r.domLibrary && !standardTypeNames()[name] {
		return RuntimeDeclarationLocation{}, false
	}
	for _, declaration := range runtimeInterfaceDeclarations(name) {
		if span, known := runtimeDeclarationLocations.Load(declaration.Name); known {
			return span.(RuntimeDeclarationLocation), true
		}
	}
	return RuntimeDeclarationLocation{}, false
}

// RuntimeMemberDeclaration locates a member in the embedded runtime declarations.
func (r *Result) RuntimeMemberDeclaration(member *syntax.Member) (RuntimeDeclarationLocation, bool) {
	property, ok := member.Property.(*syntax.Identifier)
	if !ok || member.Computed {
		return RuntimeDeclarationLocation{}, false
	}
	receiver, arguments := r.runtimeReceiver(member.Object)
	if r.classes[receiver].Declaration != nil {
		return RuntimeDeclarationLocation{}, false
	}
	var location RuntimeDeclarationLocation
	var found bool
	walkRuntimeMembers(receiver, arguments, func(node syntax.Node, _ map[string]string) bool {
		var name *syntax.Identifier
		switch node := node.(type) {
		case *syntax.InterfaceMethod:
			name = node.Name
		case *syntax.InterfaceProperty:
			name = node.Name
		}
		if name == nil || name.Name != property.Name {
			return true
		}
		if span, known := runtimeDeclarationLocations.Load(name); known {
			location, found = span.(RuntimeDeclarationLocation), true
		}
		return !found
	})
	return location, found
}

type RuntimeMember struct {
	Name     string
	Type     string
	Method   bool
	Computed bool
	Class    bool
}

func (r *Result) RuntimeMembers(receiver syntax.Node) []RuntimeMember {
	name, arguments := r.runtimeReceiver(receiver)
	return runtimeMembers(name, arguments, r.classes[name].Declaration != nil)
}

func (r *Result) receiverTypeWithArguments(receiver syntax.Node) string {
	// The declared text of an indexed or conditional type can still
	// contain its generic parameters after checking the primitive value.
	checked := r.Types[receiver]
	if strings.HasSuffix(checked, "?") || strings.Contains(checked, " | ") {
		checked = assertedNonNullType(checked)
	}
	if primitiveBox(checked) != "" {
		return checked
	}
	if member := r.typeMembers[receiver]; member.scope != nil && member.name != "" {
		if member.scope.isPackageDependency() {
			return member.renderBoundName(make(map[typeMember]string), 0)
		}
		return member.scope.substituteArguments(member.name, make(map[aliasReference]bool))
	}
	return r.Types[receiver]
}

func arrayReceiver(name string) (string, string) {
	if element, readOnly, array := arrayType(name); array {
		if readOnly {
			return "ReadonlyArray", element
		}
		return "Array", element
	}
	if strings.HasPrefix(name, "Array<") || strings.HasPrefix(name, "ReadonlyArray<") {
		if base, args := typeReference(name); len(args) == 1 {
			return base, args[0]
		}
	}
	return "", ""
}

// A receiver can retain an alias for display after the checker has
// resolved it to an array. Keep a direct array's declared element in its
// original scope, and use the checked type for aliases.
func (r *Result) runtimeArrayReceiver(node syntax.Node, annotation string) (string, string) {
	name, element := arrayReceiver(annotation)
	if name == "" {
		resolved := r.Types[node]
		if resolved == annotation {
			return "", ""
		}
		name, element = arrayReceiver(resolved)
		if name == "" {
			return "", ""
		}
		// Only follow an actual alias. The checked type can also be a
		// widened array for a const tuple whose literal elements matter.
		if _, alias := r.typeMembers[node].declarationAlias().definition.(*syntax.TypeAlias); !alias {
			return "", ""
		}
	} else if strings.HasSuffix(annotation, "[]") {
		return name, element
	} else if r.typeMembers[node].shadowsRuntimeInterface() {
		return "", ""
	}
	if r.classes[name].Declaration != nil {
		return "", ""
	}
	return name, element
}

// Ambient interfaces augment built-ins. Module-local declarations
// shadow them, even if they have the same generic arity.
func (member typeMember) shadowsRuntimeInterface() bool {
	if member.scope == nil {
		return false
	}
	alias := member.declarationAlias()
	return alias.object != nil && alias.scope.ambientOrigin(alias.definition) == "" && alias.scope.filePath() != ""
}

func (r *Result) runtimeReceiver(receiver syntax.Node) (string, []string) {
	textualType := r.receiverTypeWithArguments(receiver)
	if name := primitiveBox(textualType); name != "" {
		return name, nil
	}
	if id, ok := receiver.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.runtimeType != "" {
			return binding.runtimeType, nil
		}
	}
	if name, element := r.runtimeArrayReceiver(receiver, textualType); name != "" {
		return name, []string{element}
	}
	if _, tuple := tupleElements(textualType); tuple {
		element, found := indexedMember(textualType, "number")
		if !found {
			element = "never"
		}
		if strings.HasPrefix(textualType, "readonly ") {
			return "ReadonlyArray", []string{element}
		}
		return "Array", []string{element}
	}
	if member, ok := receiver.(*syntax.Member); ok && !member.Computed {
		if property, ok := member.Property.(*syntax.Identifier); ok && property.Name == "constructor" {
			class, _ := typeReference(r.TextualType(member.Object))
			if r.classes[class].Declaration != nil {
				return "Function", nil
			}
		}
	}
	name, arguments := typeReference(strings.TrimSuffix(assertedNonNullType(textualType), globalThisIntersection))
	if typeIdentifier(name) && r.typeMembers[receiver].shadowsRuntimeInterface() {
		return "", nil
	}
	return name, arguments
}

func interfaceMethodCompletion(declaration *syntax.InterfaceMethod, specialize func(string) string) RuntimeMember {
	label := completionSignature(declaredSignatureOf(declaration), typeName(declaration.ReturnType, ""), specialize)
	return RuntimeMember{Name: declaration.Name.Name, Type: label, Method: true, Computed: declaration.Computed}
}

func runtimeMembers(name string, arguments []string, class bool) []RuntimeMember {
	var result []RuntimeMember
	seen := make(map[string]bool)
	walkRuntimeMembers(name, arguments, func(node syntax.Node, replacements map[string]string) bool {
		var member RuntimeMember
		switch declaration := node.(type) {
		case *syntax.InterfaceProperty:
			member = RuntimeMember{Name: declaration.Name.Name, Type: substituteTypeNames(declaration.TypeAnnotation.Name, replacements)}
		case *syntax.InterfaceMethod:
			if declaration.ReturnType == nil {
				return true
			}
			member = interfaceMethodCompletion(declaration, func(annotation string) string {
				return rewriteTypeNames(annotation, func(name string) (string, bool) {
					for _, parameter := range declaration.TypeParameters {
						if parameter.Name.Name == name {
							return "", false
						}
					}
					value, ok := replacements[name]
					return value, ok
				})
			})
		default:
			return true
		}
		if (typeIdentifier(member.Name) || strings.HasPrefix(member.Name, "[")) && !seen[member.Name] {
			member.Class = class
			result = append(result, member)
			seen[member.Name] = true
		}
		return true
	})
	return result
}

// A negative lookup is conclusive only after visiting the complete hierarchy.
// Keep visiting other bases even when a declaration could not be loaded.
func walkRuntimeMembers(name string, arguments []string, visit func(syntax.Node, map[string]string) bool) bool {
	if !typeIdentifier(name) {
		return false
	}
	complete := true
	seen := make(map[string]bool)
	var walk func(string, []string) bool
	walk = func(name string, arguments []string) bool {
		if seen[name] {
			return true
		}
		seen[name] = true
		declarations := runtimeInterfaceDeclarations(name)
		if len(declarations) == 0 {
			complete = false
		}
		for _, declaration := range declarations {
			replacements := make(map[string]string)
			for index, parameter := range declaration.TypeParameters {
				if index < len(arguments) {
					replacements[parameter.Name.Name] = arguments[index]
				}
			}
			for _, node := range declaration.Members {
				if !visit(node, replacements) {
					return false
				}
			}
			for _, parent := range declaration.ExtendsTypes {
				base, arguments := typeReference(substituteTypeNames(parent.Name, replacements))
				if !walk(base, arguments) {
					return false
				}
			}
		}
		return true
	}
	return walk(name, arguments) && complete
}
