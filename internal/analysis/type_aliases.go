package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

// TypeImport describes a source declaration and the declarations visible beside it.
type TypeImport struct {
	Declaration syntax.Node
	Siblings    []syntax.Node
}

type typeAlias struct {
	parameters []*syntax.TypeParameter
	target     string
	scope      *scope
}

func (r *Result) installTypeImports(file *scope, imports map[string]TypeImport) {
	for name, item := range imports {
		origin := file.parent.child()
		for _, sibling := range item.Siblings {
			switch node := sibling.(type) {
			case *syntax.TypeAlias:
				origin.defineAlias(node.Name.Name, node)
			case *syntax.Interface:
				origin.defineType(node.Name.Name, "object")
			}
		}
		switch declaration := item.Declaration.(type) {
		case *syntax.TypeAlias:
			file.setAlias(name, typeAlias{declaration.TypeParameters, declaration.TargetType.Name, origin})
		case *syntax.Interface:
			r.Interfaces[name] = declaration
			file.defineType(name, "object")
		}
	}
}

func (s *scope) defineType(name, target string) {
	s.setAlias(name, typeAlias{target: target, scope: s})
}

func (s *scope) defineAlias(name string, node *syntax.TypeAlias) {
	s.setAlias(name, typeAlias{node.TypeParameters, node.TargetType.Name, s})
}

func (s *scope) setAlias(name string, alias typeAlias) {
	if s.aliases == nil {
		s.aliases = make(map[string]typeAlias)
	}
	s.aliases[name] = alias
}

type aliasReference struct {
	scope *scope
	name  string
}

func (s *scope) resolveType(name string) string {
	return s.resolveAlias(name, make(map[aliasReference]bool))
}

func (s *scope) resolveAlias(name string, seen map[aliasReference]bool) string {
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
		if !exists || len(alias.parameters) != len(args) {
			continue
		}
		reference := aliasReference{current, base}
		if seen[reference] {
			return "any"
		}
		seen[reference] = true
		target := alias.target
		if len(args) > 0 {
			replacements := make(map[string]string, len(alias.parameters))
			for index, parameter := range alias.parameters {
				replacements[parameter.Name.Name] = s.resolveAlias(args[index], seen)
			}
			target = substituteTypeNames(target, replacements)
		}
		target = reduceArrayConditional(target)
		resolved := alias.scope.resolveAlias(target, seen)
		delete(seen, reference)
		return resolved
	}
	return name
}

func reduceArrayConditional(name string) string {
	lhs, condition, found := strings.Cut(name, " extends (infer ")
	if !found {
		return name
	}
	variable, clauses, found := strings.Cut(condition, ")[] ? ")
	if !found {
		return name
	}
	success, fallback, found := strings.Cut(clauses, " : ")
	if !found || !typeIdentifier(variable) {
		return name
	}
	if element, ok := strings.CutSuffix(lhs, "[]"); ok {
		return substituteTypeNames(success, map[string]string{variable: element})
	}
	return fallback
}

func typeIdentifier(name string) bool {
	return name != "" && strings.Trim(name, "_$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") == ""
}
