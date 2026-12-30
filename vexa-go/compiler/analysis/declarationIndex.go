package analysis

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

// Index types before resolving value signatures. The lexical scope owns
// the index so forward references and later binding share each declaration.
func (r *Result) declarationIndexForStatements(body []syntax.Node, s *scope) {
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
}
