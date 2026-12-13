package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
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

func (s *scope) registerNamespace(node *syntax.Namespace) *namespaceMembers {
	namespace := s.declareNamespace(node.Names)
	if namespace == nil {
		return nil
	}
	local := namespace.scope
	for _, statement := range node.Body.Body {
		declared := declaration(statement)
		export, isExport := statement.(*syntax.Export)
		if node.Declared || isExport {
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
		case *syntax.TypeAlias:
			local.defineAlias(item.Name.Name, item)
		case *syntax.Interface:
			local.setAlias(item.Name.Name, interfaceAlias(item, local))
		case *syntax.Class:
			local.declareClassType(item)
		case *syntax.Namespace:
			local.registerNamespace(item)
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

func (r *Result) namespaceValue(receiver syntax.Node, name *syntax.Identifier) (typeMember, bool) {
	root, path := importedCalleeName(receiver)
	binding := r.Bindings[root]
	if binding == nil || binding.Kind != "namespace" {
		return typeMember{}, false
	}
	if scope, local := binding.declaredIn.namespaceMember(path + "." + name.Name); scope != nil {
		if symbol := scope.names[local]; symbol != nil {
			if symbol.Kind == "function" {
				if member := functionDeclarationType(symbol); member.scope != nil {
					return member, true
				}
			}
			return scope.queryValueType(local), true
		}
		if scope.namespaces[local] != nil {
			return typeMember{name: "object", scope: scope}, true
		}
	}
	r.addIssue(name, "MYL2004", "Property '%s' does not exist on type '%s'", name.Name, path)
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
			r.addIssue(name, "MYL2001", "Undefined variable '%s'", name.Name)
		}
	}
}
