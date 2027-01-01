package analysis

import (
	"cmp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type scopedBindings struct {
	scope *scope
	span  lexer.Range
}

func (r *Result) trackScope(node syntax.Node, scope *scope) {
	if r.scopedBindings != nil {
		r.scopedBindings = append(r.scopedBindings, scopedBindings{scope, node.Location()})
	}
}

func (r *Result) lexicalScope(offset int) *scope {
	var selected *scope
	width := int(^uint(0) >> 1)
	for _, candidate := range r.scopedBindings {
		if start, end := candidate.span.Start.Offset, candidate.span.End.Offset; start <= offset && offset <= end && end-start <= width {
			selected, width = candidate.scope, end-start
		}
	}
	return selected
}

// HasRenameConflict tests only scopes containing a competing declaration.
// No second project index or full symbol table per reference is needed.
func (r *Result) HasRenameConflict(target *Binding, newName string) bool {
	for _, current := range r.scopedBindings {
		competing := current.scope.names[newName]
		if competing == nil || competing.Name == nil || competing.ImplicitReceiver() {
			continue
		}
		if current.scope == target.declaredIn {
			return true
		}
		for id, binding := range r.Bindings {
			if binding != nil && binding.Name == target.Name && current.span.Start.Offset <= id.Range.Start.Offset && id.Range.Start.Offset < current.span.End.Offset {
				return true
			}
		}
	}
	return false
}

func (b *Binding) ImplicitReceiver() bool {
	return b.Kind == "extensionMember" || b.Kind == "implicitExtension"
}

// ReceiverTypeLabel uses the same optional read type for hover and completion.
func (b *Binding) ReceiverTypeLabel() string {
	return optionalTypeLabel(b.Type)
}

// MethodResult includes the return type inferred while checking the method body.
func (r *Result) MethodResult(method *syntax.Method, fallback string) string {
	return cmp.Or(r.methodResults[method], fallback)
}

// LexicalBindings returns each enclosing scope's symbols in declaration order,
// starting with the innermost scope and ending with the source file.
func (r *Result) LexicalBindings(offset int) [][]Binding {
	selected := r.lexicalScope(offset)
	var result [][]Binding
	for current := selected; current != nil; current = current.parent {
		var bindings []Binding
		for name, binding := range current.names {
			copy := *binding
			if binding.ImplicitReceiver() {
				access, _ := classMemberAccess(binding.Declaration)
				if name == "constructor" || !selected.canAccessClassMember(binding.methodOwner, access) {
					continue
				}
				if copy.Name == nil {
					copy.Name = &syntax.Identifier{Name: name}
				}
			}
			if copy.Name != nil {
				copy.Type = selected.bindingType(binding)
				if binding.ImplicitReceiver() {
					copy.Type = copy.ReceiverTypeLabel()
				}
				if method, ok := binding.Declaration.(*syntax.Method); ok {
					copy.Type = r.MethodResult(method, copy.Type)
				}
				if receiver := current.names["this"]; receiver != nil && copy.Type == "this" && binding.ImplicitReceiver() {
					copy.Type = receiver.Type
				}
				bindings = append(bindings, copy)
			}
		}
		for name, alias := range current.aliases {
			var identifier *syntax.Identifier
			switch declaration := alias.definition.(type) {
			case *syntax.TypeAlias:
				identifier = declaration.Name
			case *syntax.Interface:
				identifier = declaration.Name
			}
			if identifier != nil && alias.scope == current && current.names[name] == nil {
				bindings = append(bindings, Binding{Name: identifier, Declaration: alias.definition, Type: name, Kind: "class"})
			}
		}
		slices.SortFunc(bindings, func(a, b Binding) int {
			return cmp.Or(cmp.Compare(a.Name.Range.Start.Offset, b.Name.Range.Start.Offset), cmp.Compare(a.Name.Name, b.Name.Name))
		})
		if receiver := current.names["this"]; receiver != nil && receiver.Name == nil && (current.enclosingClass != nil || receiver.Kind == "extensionReceiver") {
			bindings = append([]Binding{{Name: &syntax.Identifier{Name: "this"}, Kind: "variable", Type: receiver.Type}}, bindings...)
		}
		result = append(result, bindings)
		if current.global {
			break
		}
	}
	return result
}

// HasTypeName reports whether a simple annotation can be resolved in the
// declaration's lexical context.
func (b Binding) HasTypeName(name string) bool {
	if primitiveType(name) != "" || name == "any" || name == "object" || name == "numeric" || name == "symbol" {
		return true
	}
	for owner := b.declaredIn; owner != nil; owner = owner.parent {
		if _, present := owner.aliasAt(name); present {
			return true
		}
		if item := owner.importedType(name); item.Declaration != nil {
			return true
		}
		if binding := owner.names[name]; binding != nil && (binding.Kind == "class" || binding.Kind == "enum") {
			return true
		}
	}
	return false
}

func decoratorSignature(signature genericSignature) bool {
	parameters := signature.parameters
	if len(parameters) > 1 {
		context, _ := typeReference(typeName(parameters[1].TypeAnnotation, ""))
		if decoratorContextTarget(context) != "" {
			return true
		}
	}
	return len(parameters) == 1 && typeName(parameters[0].TypeAnnotation, "") == "Function"
}

func decoratorType(name string) bool {
	switch name {
	case "ClassDecorator", "MethodDecorator", "PropertyDecorator", "ParameterDecorator":
		return true
	}
	return false
}

// DecoratorCompletion checks the visible binding and the signature returned
// by a factory. Resolve a returned generic function through its bound identifier
// when the rendered return type does not retain its type parameters.
func (r *Result) DecoratorCompletion(binding Binding) (factory, available bool) {
	decl := binding.Declaration
	if _, imported := decl.(*syntax.Import); imported {
		decl = binding.declaredIn.importedType(binding.Name.Name).Declaration
	}
	if variable, ok := decl.(*syntax.Variable); ok {
		if decoratorType(typeName(variable.TypeAnnotation, "")) {
			return false, true
		}
		decl = variable.Initializer
	}
	signature := genericSignatureOf(decl)
	if signature.parameters == nil {
		signature, _ = callableValueSignature(binding.member)
	}
	if decoratorSignature(signature) {
		return false, true
	}
	result := typeName(signature.returnType, binding.Type)
	if decoratorType(result) {
		return true, true
	}
	if strings.Contains(result, "=>") {
		if returned, ok := callableValueSignature(typeMember{name: result, scope: binding.declaredIn}); ok && decoratorSignature(returned) {
			return true, true
		}
	}
	if function, ok := decl.(*syntax.Function); ok && function.Body != nil && len(function.Body.Body) == 1 {
		if ret, ok := function.Body.Body[0].(*syntax.Expression); ok && ret.Kind == syntax.ReturnStatement {
			value := ret.Expression
			if id, ok := value.(*syntax.Identifier); ok && r.Bindings[id] != nil {
				value = r.Bindings[id].Declaration
			}
			if decoratorSignature(genericSignatureOf(value)) {
				return true, true
			}
		}
	}
	return false, false
}

// ImportedDeclaration resolves the value side of a bound import.
func (b Binding) ImportedDeclaration() syntax.Node {
	if _, ok := b.Declaration.(*syntax.Import); !ok {
		return nil
	}
	item := b.declaredIn.importedType(b.Name.Name)
	if item.ValueDeclaration != nil {
		return item.ValueDeclaration
	}
	return item.Declaration
}

// ImportedFunctionSignature returns the declared signature of an imported function.
func (b Binding) ImportedFunctionSignature() *InvocationSignature {
	function, ok := b.ImportedDeclaration().(*syntax.Function)
	if !ok || function.ReturnType == nil {
		return nil
	}
	signature := invocationSignature(b.Name.Name, genericSignatureOf(function), nil, function.Comments)
	return &signature
}

// ImportedNamespaceType describes the public values of a namespace import.
func (b Binding) ImportedNamespaceType() string {
	imported, ok := b.Declaration.(*syntax.Import)
	if !ok || imported.NamespaceImport != b.Name {
		return ""
	}
	item := b.declaredIn.importedType(b.Name.Name)
	if item.NamespaceProgram == nil {
		return ""
	}
	var fields []string
	seen := make(map[string]bool)
	for _, entry := range item.NamespaceProgram.Body {
		exported, public := entry.(*syntax.Export)
		if !public || exported.TypeOnly || exported.Default {
			continue
		}
		declared := exported.Declaration
		var annotation string
		switch value := declared.(type) {
		case *syntax.Class:
			annotation = value.Name.Name
		case *syntax.Enum:
			annotation = value.Name.Name
		case *syntax.Variable:
			annotation = typeName(value.TypeAnnotation, "unknown")
		case *syntax.Function:
			signature := invocationSignature(value.Name.Name, genericSignatureOf(value), nil, nil)
			annotation = "(" + strings.Join(signature.Parameters, ", ") + ") => " + typeName(value.ReturnType, "unknown")
		default:
			continue
		}
		for _, name := range declarationNames(declared) {
			if !seen[name.Name] {
				seen[name.Name] = true
				fields = append(fields, name.Name+": "+annotation)
			}
		}
	}
	if len(fields) == 0 {
		return ""
	}
	return "{ " + strings.Join(fields, ", ") + " }"
}

// CompletionParameterType renders unresolved parts of structural annotations.
func (b Binding) CompletionParameterType() string {
	if !strings.HasPrefix(b.Type, "{") {
		return b.Type
	}
	shape, known := objectShape(b.Type, b.declaredIn)
	if !known {
		return b.Type
	}
	return shape.render(func(field typeMember) string {
		if typeIdentifier(field.name) && !b.HasTypeName(field.name) {
			return "unknown"
		}
		return field.name
	})
}

// SourcePath identifies the file where this binding was declared.
func (b Binding) SourcePath() string {
	return b.declaredIn.declarationPath(b.Declaration)
}

func (s *scope) filePath() string {
	for owner := s; owner != nil; owner = owner.parent {
		if owner.sourcePath != "" {
			return owner.sourcePath
		}
	}
	return ""
}

func (s *scope) declarationPath(declaration syntax.Node) string {
	if origin := s.ambientOrigin(declaration); origin != "" {
		return origin
	}
	return s.filePath()
}

func (s *scope) ambientOrigin(declaration syntax.Node) string {
	for current := s; current != nil; current = current.parent {
		if path := current.ambientOrigins[declaration]; path != "" {
			return path
		}
	}
	return ""
}

func (s *scope) ambientDeclarationScope(declaration syntax.Node) *scope {
	if path := s.ambientOrigin(declaration); path != "" && path != s.filePath() {
		origin := s.child()
		origin.sourcePath = path
		for current := s; current != nil; current = current.parent {
			if current.ambientTypeImports != nil {
				imports := current.ambientTypeImports(declaration)
				origin.lookupImport = imports.Lookup
				origin.lookupTypeModule = imports.LookupTypeModule
				break
			}
		}
		return origin
	}
	return s
}
