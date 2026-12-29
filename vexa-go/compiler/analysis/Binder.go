package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type scope struct {
	parent                 *scope
	names                  map[string]*Binding
	futureBindings         map[string]*Binding
	narrowed               map[flowReference]typeMember
	classDeclarations      map[string]*classMembers
	namespaces             map[string]*namespaceMembers
	aliases                map[string]typeAlias
	arguments              map[string]typeMember
	imports                map[string]TypeImport
	lookupImport           func(string) TypeImport
	lookupTypeModule       func(string) TypeImport
	importedScopes         map[importedScopeKey]*scope
	lookupValue            func(string) ImportedType
	namedInterfaces        bool
	packageDependency      bool
	sourcePath             string
	hasArguments           bool
	functionDepth          int
	global                 bool
	synchronous            bool
	returns                returnContract
	control                controlFlowContext
	enclosingClass         *syntax.Class
	enclosingMethod        *syntax.Method
	declaredTypeParameters []*syntax.TypeParameter
	annotations            map[string]*syntax.AnnotationStatement
	ambientOrigins         map[syntax.Node]string
	ambientTypeImports     func(syntax.Node) TypeImport
	sourceProgram          *syntax.Program
}

func (s *scope) child() *scope {
	return &scope{parent: s, names: make(map[string]*Binding), functionDepth: s.functionDepth, hasArguments: s.hasArguments, synchronous: s.synchronous, returns: s.returns, control: s.control}
}

func (s *scope) lookup(name string) *Binding {
	for current := s; current != nil; current = current.parent {
		if binding := current.names[name]; binding != nil {
			return binding
		}
		if s.functionDepth > current.functionDepth {
			if binding := current.futureBindings[name]; binding != nil {
				return binding
			}
		}
	}
	return nil
}

func (s *scope) annotationType(annotation *syntax.Identifier, fallback string) string {
	if annotation == nil {
		return fallback
	}
	return s.resolveType(annotation.Name)
}

func (r *Result) bind(s *scope, name *syntax.Identifier, declaration syntax.Node, kind, valueType string) *Binding {
	binding := s.names[name.Name]
	if binding == nil {
		binding = s.futureBindings[name.Name]
	}
	if binding == nil || binding.Name != name || binding.Declaration != declaration {
		binding = &Binding{Name: name, Declaration: declaration, declaredIn: s}
	}
	s.names[name.Name] = binding
	delete(s.futureBindings, name.Name)
	binding.Kind, binding.Type = kind, valueType
	r.Bindings[name] = binding
	return binding
}

func (r *Result) statements(body []syntax.Node, s *scope) {
	if !r.skipTypeChecks {
		r.checkDuplicateDeclarations(body, s)
	}
	for _, statement := range body {
		switch node := declaration(statement).(type) {
		case *syntax.Namespace:
			s.registerNamespace(node, declarationModule(s.ambientOrigin(node)))
		case *syntax.TypeAlias:
			s.defineAlias(node.Name.Name, node)
		case *syntax.AnnotationStatement:
			if !r.skipTypeChecks {
				if s.annotations == nil {
					s.annotations = make(map[string]*syntax.AnnotationStatement)
				}
				s.annotations[node.Name.Name] = node
			}
		case *syntax.Interface:
			r.Interfaces[node.Name.Name] = node
			if !s.namedInterfaces || s.aliases[node.Name.Name].object == nil {
				s.setAlias(node.Name.Name, interfaceAlias(node, s))
			}
		case *syntax.Enum:
			r.Enums[node.Name.Name] = node
		}
	}
	// Function declarations are visible throughout their lexical scope.
	for _, node := range body {
		switch statement := declaration(node).(type) {
		case *syntax.Class:
			r.declareClass(statement, s)
			r.registerClassOperators(statement)
		case *syntax.Variable:
			if statement.ReceiverType == nil {
				for _, declarator := range statement.Declarators() {
					for _, name := range syntax.BindingIdentifiers(declarator.Name) {
						if s.names[name.Name] != nil || s.futureBindings[name.Name] != nil {
							continue
						}
						valueType := s.ambientDeclarationScope(declarator).annotationType(declarator.TypeAnnotation, "any")
						if s.global {
							r.bind(s, name, declarator, declarator.DeclarationKind, valueType)
							continue
						}
						if s.futureBindings == nil {
							s.futureBindings = make(map[string]*Binding)
						}
						s.futureBindings[name.Name] = &Binding{Name: name, Declaration: declarator, Kind: declarator.DeclarationKind, Type: valueType, declaredIn: s}
					}
				}
			}
		case *syntax.Function:
			if statement.ReceiverType != nil {
				r.registerFunctionExtension(statement, s)
			} else {
				result := s.annotationType(statement.ReturnType, "any")
				prior := s.names[statement.Name.Name]
				binding := r.bind(s, statement.Name, statement, "function", callableResult(result, statement.Async || statement.Sync, statement.Generator))
				binding.overloaded = prior != nil && prior.Kind == "function"
			}
		}
	}
	r.declareOverloads(body, s)
	for _, node := range body {
		r.statement(declaration(node), s)
	}
	if !r.skipTypeChecks {
		for _, statement := range body {
			if exported, ok := statement.(*syntax.Export); ok {
				r.checkLocalExport(exported, s)
			}
		}
	}
}

func (r *Result) bindPattern(node, declaration syntax.Node, s *scope, kind, valueType string) {
	switch n := node.(type) {
	case *syntax.Identifier:
		r.bind(s, n, declaration, kind, valueType)
	case *syntax.ArrayBinding:
		tuple, tupleType := tupleElements(valueType)
		elementType, _, homogeneous := arrayType(valueType)
		for index, element := range n.Elements {
			item, rest := element.(*syntax.BindingItem)
			rest = rest && item.Rest
			current := "any"
			if homogeneous {
				current = elementType
				if rest {
					current = valueType
				}
			} else if tupleType && index < len(tuple) {
				current = tuple[index]
				if rest {
					current = "[" + strings.Join(tuple[index:], ", ") + "]"
				}
			}
			r.bindPattern(element, declaration, s, kind, current)
		}
	case *syntax.ObjectBinding:
		for _, element := range n.Elements {
			r.bindPattern(element, declaration, s, kind, "any")
		}
	case *syntax.BindingItem:
		if n.Computed {
			r.expression(n.PropertyName, s)
		}
		r.expression(n.Initializer, s)
		r.bindPattern(n.Name, declaration, s, kind, s.annotationType(n.TypeAnnotation, valueType))
	}
}

func (r *Result) refineObjectBinding(binding *syntax.ObjectBinding, member typeMember) {
	if member.scope == nil {
		return
	}
	seen := make(map[aliasReference]bool)
	for _, element := range binding.Elements {
		item, ok := element.(*syntax.BindingItem)
		if !ok || item.Rest || item.TypeAnnotation != nil || item.Initializer != nil {
			continue
		}
		key := item.PropertyName
		if key == nil {
			key = item.Name
		}
		property := objectPropertyName(key)
		if item.Computed {
			property = computedObjectKey(key, member.scope)
		}
		property = propertyKey(property)
		if property == "" {
			continue
		}
		field, found := member.at(strconv.Quote(property), seen)
		if !found {
			continue
		}
		switch name := item.Name.(type) {
		case *syntax.Identifier:
			symbol := r.Bindings[name]
			symbol.Type = field.resolvedName(seen)
			symbol.member = field
		case *syntax.ObjectBinding:
			r.refineObjectBinding(name, field)
		}
	}
}

func (r *Result) parameterScope(parameters []*syntax.Parameter, parent *scope, requireAnnotation bool, types []*syntax.TypeParameter, result *syntax.Identifier) *scope {
	local := parent.child()
	local.functionDepth++
	local.synchronous = false
	local.returns = returnContract{}
	local.control = controlFlowContext{}
	local.declaredTypeParameters = types
	var unresolved map[*syntax.Parameter]bool
	if !r.skipTypeChecks {
		r.reportUnknownTypes(result, local)
		for _, parameter := range parameters {
			if parameter.ThisParameter {
				continue
			}
			if _, object := parameter.Name.(*syntax.ObjectBinding); object {
				syntax.WalkNodes(parameter.Name, func(node syntax.Node) bool {
					if item, ok := node.(*syntax.BindingItem); ok {
						r.reportUnknownTypes(item.TypeAnnotation, local)
						return true
					}
					_, object := node.(*syntax.ObjectBinding)
					return object
				}, nil)
			}
			if r.reportUnknownTypes(parameter.TypeAnnotation, local) {
				if unresolved == nil {
					unresolved = make(map[*syntax.Parameter]bool)
				}
				unresolved[parameter] = true
			}
		}
	}
	for _, parameter := range parameters {
		if !r.skipTypeChecks && requireAnnotation && !r.program.TypeScript && parameter.TypeAnnotation == nil && parameter.DefaultValue == nil {
			if identifier, ok := parameter.Name.(*syntax.Identifier); ok && !parameter.ThisParameter {
				r.addIssue(identifier, "MYL2023", "Parameter '%s' must declare an explicit type annotation", identifier.Name)
			}
		}
		valueType := r.expression(parameter.DefaultValue, local)
		parameterType := local.annotationType(parameter.TypeAnnotation, valueType)
		if !r.skipTypeChecks && parameter.Rest && parameter.TypeAnnotation != nil &&
			(primitiveType(parameterType) != "" && parameterType != "unknown" || parameter.TypeAnnotation.Name == "any") {
			if identifier, ok := parameter.Name.(*syntax.Identifier); ok {
				r.addIssue(parameter.TypeAnnotation, "MYL2000", "Rest parameter '%s' must have an array type", identifier.Name)
			}
		}
		if unresolved[parameter] {
			parameterType = "unknown"
		}
		r.bindPattern(parameter.Name, parameter, local, "parameter", parameterType)
		if unresolved[parameter] {
			for _, name := range syntax.BindingIdentifiers(parameter.Name) {
				r.Bindings[name].unresolvedType = true
			}
		} else if parameter.TypeAnnotation != nil {
			member := typeMember{name: parameter.TypeAnnotation.Name, scope: local}
			switch binding := parameter.Name.(type) {
			case *syntax.Identifier:
				r.Bindings[binding].member = member
			case *syntax.ObjectBinding:
				r.refineObjectBinding(binding, member)
			}
		}
	}
	return local
}
