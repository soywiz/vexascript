package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type namespaceMembers struct {
	scope   *scope
	exports map[string]string
}

func (s *scope) declareNamespace(names []*syntax.Identifier) *namespaceMembers {
	var namespace *namespaceMembers
	for _, part := range names {
		if s.namespaces == nil {
			s.namespaces = make(map[string]*namespaceMembers)
		}
		current := s.namespaces[part.Name]
		if current == nil {
			current = &namespaceMembers{scope: s.child(), exports: make(map[string]string)}
			s.namespaces[part.Name] = current
		}
		if namespace != nil {
			namespace.exports[part.Name] = part.Name
		}
		namespace, s = current, current.scope
	}
	return namespace
}

func declarationNames(node syntax.Node) []*syntax.Identifier {
	switch node := node.(type) {
	case *syntax.Variable:
		return node.BindingIdentifiers()
	case *syntax.Function:
		return []*syntax.Identifier{node.Name}
	case *syntax.Class:
		return []*syntax.Identifier{node.Name}
	case *syntax.Enum:
		return []*syntax.Identifier{node.Name}
	case *syntax.Interface:
		return []*syntax.Identifier{node.Name}
	case *syntax.TypeAlias:
		return []*syntax.Identifier{node.Name}
	case *syntax.Namespace:
		if len(node.Names) != 0 {
			return node.Names[:1]
		}
	}
	return nil
}

func (s *scope) registerNamespace(node *syntax.Namespace, ambient bool) *namespaceMembers {
	namespace := s.declareNamespace(node.Names)
	if namespace == nil {
		return nil
	}
	local := namespace.scope
	local.namedInterfaces = local.namedInterfaces || ambient || node.Declared
	for _, statement := range node.Body.Body {
		declared := declaration(statement)
		export, isExport := statement.(*syntax.Export)
		if ambient || node.Declared || isExport {
			for _, name := range declarationNames(declared) {
				namespace.exports[name.Name] = name.Name
			}
		}
		if isExport && export.From == nil && export.Specifiers != nil {
			for _, specifier := range *export.Specifiers {
				namespace.exports[specifier.Exported.Name] = specifier.LocalName()
			}
		}
		switch item := declared.(type) {
		case *syntax.Variable:
			if ambient || node.Declared {
				for _, declarator := range item.Declarators() {
					valueType := "any"
					if declarator.TypeAnnotation != nil {
						valueType = declarator.TypeAnnotation.Name
					} else if declarator.DeclarationKind == "const" {
						if literal, ok := declarator.Initializer.(*syntax.Literal); ok {
							valueType = argumentLiteralName(literal, literalType(literal))
						}
					}
					if valueType == "any" {
						continue
					}
					for _, name := range declarator.BindingIdentifiers() {
						local.names[name.Name] = &Binding{
							Name: name, Declaration: declarator, Kind: declarator.DeclarationKind, declaredIn: local,
							Type:   valueType,
							member: typeMember{name: valueType, scope: local},
						}
					}
				}
			}
		case *syntax.TypeAlias:
			local.defineAlias(item.Name.Name, item)
		case *syntax.Interface:
			alias := interfaceAlias(item, local)
			if previous := local.aliases[item.Name.Name].object; local.namedInterfaces && previous != nil && previous != item {
				// Reopened namespaces contribute to one interface. Leave the
				// parsed declarations unchanged for other files and requests.
				merged := *item
				merged.Members = slices.Concat(previous.Members, item.Members)
				merged.ExtendsTypes = slices.Concat(previous.ExtendsTypes, item.ExtendsTypes)
				alias.object = &merged
			}
			local.setAlias(item.Name.Name, alias)
		case *syntax.Class:
			local.declareClassType(item)
		case *syntax.Namespace:
			local.registerNamespace(item, ambient || node.Declared)
		}
	}
	return namespace
}

func (s *scope) namespaceMember(path string) (*scope, string) {
	first, rest, dotted := strings.Cut(path, ".")
	if !dotted {
		return nil, ""
	}
	namespace := s.namespaces[first]
	for namespace != nil {
		part, tail, nested := strings.Cut(rest, ".")
		local, visible := namespace.exports[part]
		if !visible {
			return nil, ""
		}
		if !nested {
			return namespace.scope, local
		}
		namespace, rest = namespace.scope.namespaces[local], tail
	}
	return nil, ""
}

func (r *Result) analyzeNamespace(node *syntax.Namespace, origin *scope) {
	local := origin
	if len(node.Names) != 0 {
		r.bind(origin, node.Names[0], node, "namespace", "object")
		local = origin.declareNamespace(node.Names).scope
	} else if !node.Global {
		local = origin.child()
	}
	r.statements(node.Body.Body, local)
	r.collectJSXIntrinsicElements(node, local)
}

func (r *Result) importedNamespaceValue(node *syntax.Member, caller *scope) (typeMember, bool) {
	root, path := importedCalleeName(node)
	binding := r.Bindings[root]
	if binding == nil {
		return typeMember{}, false
	}
	if _, imported := binding.Declaration.(*syntax.Import); !imported {
		return typeMember{}, false
	}
	for current := caller; current != nil; current = current.parent {
		item := current.importedType(path)
		if function, ok := item.Declaration.(*syntax.Function); ok {
			origin := current.importScope(item)
			return typeMember{name: "function", scope: origin, method: function, declaration: function.Name}, true
		}
		if variable := item.ValueDeclaration; variable != nil && variable.TypeAnnotation != nil {
			origin := current.importScope(item)
			member := origin.scopedArgument(variable.TypeAnnotation.Name, make(map[aliasReference]bool))
			member.declaration, _ = variable.Name.(*syntax.Identifier)
			member.declarationPath = item.SourcePath
			return member, true
		}
	}
	return typeMember{}, false
}

func (r *Result) namespaceValue(receiver syntax.Node, name *syntax.Identifier) (typeMember, bool) {
	root, path := importedCalleeName(receiver)
	binding := r.Bindings[root]
	if binding == nil || binding.Kind != "namespace" {
		return typeMember{}, false
	}
	if scope, local := binding.declaredIn.namespaceMember(path + "." + name.Name); scope != nil {
		if symbol := scope.names[local]; symbol != nil {
			member := scope.queryValueType(local)
			if function, ok := symbol.Declaration.(*syntax.Function); ok {
				if callable := functionDeclarationType(symbol); callable.scope != nil {
					member = callable
				} else {
					member = typeMember{name: "function", scope: scope, method: function}
				}
			}
			member.declaration, member.declarationPath = symbol.Name, symbol.SourcePath()
			return member, true
		}
		if scope.namespaces[local] != nil {
			return typeMember{name: "object", scope: scope}, true
		}
	}
	r.addIssue(name, CodeMissingMember, "Property '%s' does not exist on type '%s'", name.Name, path)
	return typeMember{name: "unknown", scope: binding.declaredIn}, true
}

func (r *Result) checkLocalExport(export *syntax.Export, origin *scope) {
	if export.From != nil || export.Specifiers == nil {
		return
	}
	for _, entry := range *export.Specifiers {
		name := entry.Local
		if name == nil {
			name = entry.Exported
		}
		if binding := origin.lookup(name.Name); binding != nil {
			r.Bindings[name] = binding
			continue
		}
		found := false
		for s := origin; s != nil; s = s.parent {
			if _, known := s.aliasAt(name.Name); known {
				found = true
				break
			}
		}
		if !found {
			r.addIssue(name, CodeUndefinedVariable, "Undefined variable '%s'", name.Name)
		}
	}
}
