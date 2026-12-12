package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

// TypeImport describes an imported declaration and its original lexical context.
type TypeImport struct {
	Declaration     syntax.Node
	Siblings        []syntax.Node
	Namespace       func(string) TypeImport
	Lookup          func(string) TypeImport
	LookupValueType func(string) string
}

type typeAlias struct {
	parameters []*syntax.TypeParameter
	target     string
	scope      *scope
	definition *syntax.TypeAlias
}

func (r *Result) installTypeImports(file *scope, imports map[string]TypeImport) {
	file.imports = imports
	for name, item := range imports {
		if declared, ok := item.Declaration.(*syntax.Interface); ok {
			r.Interfaces[name] = declared
		}
	}
}

func (s *scope) importedType(name string) TypeImport {
	if len(s.imports) == 0 && s.lookupImport == nil {
		return TypeImport{}
	}
	parts := strings.Split(name, ".")
	item, found := s.imports[parts[0]]
	if !found && s.lookupImport != nil {
		item = s.lookupImport(parts[0])
	}
	for _, part := range parts[1:] {
		if item.Namespace == nil {
			return TypeImport{}
		}
		item = item.Namespace(part)
	}
	return item
}

func (s *scope) importScope(item TypeImport) *scope {
	origin := s.parent.child()
	origin.lookupImport = item.Lookup
	origin.lookupValue = item.LookupValueType
	for _, sibling := range item.Siblings {
		switch node := sibling.(type) {
		case *syntax.TypeAlias:
			origin.defineAlias(node.Name.Name, node)
		case *syntax.Interface:
			origin.defineType(node.Name.Name, "object")
		}
	}
	return origin
}

func (s *scope) aliasForImport(name string) (typeAlias, bool) {
	item := s.importedType(name)
	switch declaration := item.Declaration.(type) {
	case *syntax.TypeAlias:
		alias := typeAlias{declaration.TypeParameters, declaration.TargetType.Name, s.importScope(item), declaration}
		s.setAlias(name, alias)
		return alias, true
	case *syntax.Interface:
		alias := typeAlias{target: "object", scope: s}
		s.setAlias(name, alias)
		return alias, true
	}
	return typeAlias{}, false
}

func (s *scope) defineType(name, target string) {
	s.setAlias(name, typeAlias{target: target, scope: s})
}

func (s *scope) defineAlias(name string, node *syntax.TypeAlias) {
	s.setAlias(name, typeAlias{node.TypeParameters, node.TargetType.Name, s, node})
}

func (s *scope) setAlias(name string, alias typeAlias) {
	if s.aliases == nil {
		s.aliases = make(map[string]typeAlias)
	}
	s.aliases[name] = alias
}

type aliasReference struct {
	scope      *scope
	name       string
	definition *syntax.TypeAlias
}

func (s *scope) resolveType(name string) string {
	return s.resolveAlias(name, make(map[aliasReference]bool))
}

func (s *scope) resolveAlias(name string, seen map[aliasReference]bool) string {
	if result, conditional := s.conditionalType(name, seen); conditional {
		return result
	}
	for _, operator := range []rune{'|', '&'} {
		if parts := splitTypeList(name, operator); len(parts) > 1 {
			for index, part := range parts {
				parts[index] = s.resolveAlias(part, seen)
			}
			return strings.Join(parts, " "+string(operator)+" ")
		}
	}
	if element, array := strings.CutSuffix(name, "[]"); array {
		return s.resolveAlias(element, seen) + "[]"
	}
	if source, indexes := indexedType(name); len(indexes) != 0 {
		resolved := s.resolveAlias(source, seen)
		for _, index := range indexes {
			member, exists := indexedMember(resolved, s.resolveAlias(index, seen))
			if !exists {
				return name
			}
			resolved = s.resolveAlias(member, seen)
		}
		return resolved
	}
	if reference, query := strings.CutPrefix(name, "typeof "); query {
		return s.typeQuery(name, reference, seen)
	}
	if elements, tuple := tupleElements(name); tuple {
		for i, element := range elements {
			elements[i] = s.resolveAlias(element, seen)
		}
		return "[" + strings.Join(elements, ", ") + "]"
	}
	base, arguments, generic := strings.Cut(name, "<")
	var args []string
	if generic && strings.HasSuffix(arguments, ">") {
		args = splitTypeList(strings.TrimSuffix(arguments, ">"), ',')
	} else {
		base = name
	}
	for current := s; current != nil; current = current.parent {
		alias, exists := current.aliases[base]
		if !exists {
			alias, exists = current.aliasForImport(base)
		}
		if !exists || len(alias.parameters) != len(args) {
			continue
		}
		reference := aliasReference{scope: current, name: base}
		if alias.definition != nil {
			reference = aliasReference{definition: alias.definition}
		}
		if seen[reference] {
			return "any"
		}
		target := alias.target
		if len(args) > 0 {
			replacements := make(map[string]string, len(alias.parameters))
			for index, parameter := range alias.parameters {
				replacements[parameter.Name.Name] = s.resolveAlias(args[index], seen)
			}
			target = substituteTypeNames(target, replacements)
		}
		seen[reference] = true
		resolved := alias.scope.resolveAlias(target, seen)
		delete(seen, reference)
		return resolved
	}
	return name
}

func typeIdentifier(name string) bool {
	return name != "" && strings.Trim(name, "_$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") == ""
}
