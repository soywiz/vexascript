package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (s *scope) typeQuery(name, reference string, seen map[aliasReference]bool) string {
	parts := strings.Split(reference, ".")
	member := s.queryValueType(parts[0])
	if member.name == "" || member.name == "any" || strings.HasPrefix(member.name, "typeof ") {
		return name
	}
	for _, property := range parts[1:] {
		var exists bool
		member, exists = member.at(strconv.Quote(property), seen)
		if !exists {
			return name
		}
	}
	return member.scope.resolveAlias(member.name, seen)
}

func (s *scope) queryValueType(name string) typeMember {
	for current := s; current != nil; current = current.parent {
		if binding := current.names[name]; binding != nil {
			if binding.typeScope != nil {
				return typeMember{binding.Type, binding.typeScope}
			}
			if declared, ok := binding.Declaration.(*syntax.Variable); ok && binding.Type == "object" && declared.TypeAnnotation != nil {
				return typeMember{declared.TypeAnnotation.Name, current}
			}
			return typeMember{binding.Type, current}
		}
		if current.lookupValue != nil {
			if result := current.lookupValue(name); result.Type != "" {
				if result.typeScope != nil {
					return typeMember{result.Type, result.typeScope}
				}
				return typeMember{result.Type, current}
			}
		}
	}
	return typeMember{}
}

type typeMember struct {
	name  string
	scope *scope
}

func (r *Result) expressionMember(source syntax.Node, property string, s *scope) (typeMember, bool) {
	valueType := r.Types[source]
	if valueType == "any" || valueType == "" {
		return typeMember{}, false
	}
	member := typeMember{valueType, s}
	if origin := r.typeScopes[source]; origin != nil {
		member.scope = origin
	} else if name, ok := source.(*syntax.Identifier); ok && valueType == "object" {
		member = s.queryValueType(name.Name)
	}
	if member.scope == nil {
		return typeMember{}, false
	}
	return member.at(strconv.Quote(property), make(map[aliasReference]bool))
}

func (member typeMember) at(index string, seen map[aliasReference]bool) (typeMember, bool) {
	if text, exists := indexedMember(member.name, index); exists {
		return typeMember{text, member.scope}, true
	}
	base, args := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, exists := owner.aliasAt(base)
		if !exists {
			continue
		}
		if seen[alias.definition] {
			return typeMember{}, false
		}
		arguments, valid := member.scope.typeArguments(alias.parameters, args, seen)
		if !valid {
			continue
		}
		seen[alias.definition] = true
		defer delete(seen, alias.definition)
		if alias.object != nil {
			return alias.interfaceMember(index, arguments, seen)
		}
		target := substituteTypeNames(alias.target, arguments)
		return (typeMember{target, alias.scope}).at(index, seen)
	}
	if normalized := member.scope.resolveAlias(member.name, seen); normalized != member.name {
		return (typeMember{normalized, member.scope}).at(index, seen)
	}
	return typeMember{}, false
}

func (alias typeAlias) interfaceMember(index string, arguments map[string]string, seen map[aliasReference]bool) (typeMember, bool) {
	name := propertyKey(index)
	for _, child := range alias.object.Members {
		if property, ok := child.(*syntax.InterfaceProperty); ok && propertyKey(property.Name.Name) == name {
			target := substituteTypeNames(property.TypeAnnotation.Name, arguments)
			if property.Optional {
				target += " | undefined"
			}
			return typeMember{target, alias.scope}, true
		}
	}
	for _, parent := range alias.object.ExtendsTypes {
		if result, exists := (typeMember{substituteTypeNames(parent.Name, arguments), alias.scope}).at(index, seen); exists {
			return result, true
		}
	}
	return typeMember{}, false
}

func indexedType(name string) (string, []string) {
	if !strings.HasSuffix(name, "]") {
		return name, nil
	}
	var locations []int
	walkTopLevelType(name, func(index int, ch rune) bool {
		if index > 0 && ch == '[' {
			locations = append(locations, index)
		}
		return true
	})
	if len(locations) == 0 {
		return name, nil
	}
	base := name[:locations[0]]
	locations = append(locations, len(name))
	var indexes []string
	for i, start := range locations[:len(locations)-1] {
		end := locations[i+1]
		if end-start <= 2 || name[end-1] != ']' {
			return name, nil
		}
		indexes = append(indexes, name[start+1:end-1])
	}
	return base, indexes
}

func indexedMember(source, index string) (string, bool) {
	if element, array := strings.CutSuffix(source, "[]"); array {
		if _, err := strconv.Atoi(index); index == "number" || err == nil {
			return element, true
		}
	}
	if elements, tuple := tupleElements(source); tuple {
		if position, err := strconv.Atoi(index); err == nil && position >= 0 && position < len(elements) {
			return elements[position], true
		}
	}
	fields, _ := objectTypeFields(source)
	member, exists := fields[propertyKey(index)]
	return member, exists
}

func propertyKey(text string) string {
	if key, err := strconv.Unquote(text); err == nil {
		return key
	}
	return text
}

func objectTypeFields(name string) (map[string]string, bool) {
	if !strings.HasPrefix(name, "{") || !strings.HasSuffix(name, "}") {
		return nil, false
	}
	fields := make(map[string]string)
	for _, field := range splitTypeList(name[1:len(name)-1], ',') {
		if field == "" {
			continue
		}
		separator := topLevelTypeIndex(field, ":")
		if separator < 0 {
			return nil, false
		}
		key := strings.TrimSpace(strings.TrimPrefix(field[:separator], "readonly "))
		key, optional := strings.CutSuffix(key, "?")
		key = propertyKey(key)
		value := strings.TrimSpace(field[separator+1:])
		if optional {
			value += " | undefined"
		}
		fields[key] = value
	}
	return fields, true
}

func topLevelTypeIndex(text, delimiter string) int {
	if !strings.Contains(text, delimiter) {
		return -1
	}
	result := -1
	walkTopLevelType(text, func(index int, _ rune) bool {
		if strings.HasPrefix(text[index:], delimiter) {
			result = index
			return false
		}
		return true
	})
	return result
}

func (s *scope) conditionalType(name string, seen map[aliasReference]bool) (string, bool) {
	start := topLevelTypeIndex(name, " extends ")
	if start < 0 {
		return name, false
	}
	left, remaining := name[:start], name[start+len(" extends "):]
	question := topLevelTypeIndex(remaining, " ? ")
	if question < 0 {
		return name, false
	}
	constraint, branches := remaining[:question], remaining[question+len(" ? "):]
	depth, separator := 0, -1
	walkTopLevelType(branches, func(index int, _ rune) bool {
		switch {
		case strings.HasPrefix(branches[index:], " ? "):
			depth++
		case strings.HasPrefix(branches[index:], " : "):
			if depth == 0 {
				separator = index
				return false
			}
			depth--
		}
		return true
	})
	if separator < 0 {
		return name, false
	}
	positive, negative := branches[:separator], branches[separator+len(" : "):]
	left = s.resolveAlias(left, seen)
	if variable, inferred := strings.CutPrefix(constraint, "(infer "); inferred {
		if variable, array := strings.CutSuffix(variable, ")[]"); array && typeIdentifier(variable) {
			if element, array := strings.CutSuffix(left, "[]"); array {
				return s.resolveAlias(substituteTypeNames(positive, map[string]string{variable: element}), seen), true
			}
			return s.resolveAlias(negative, seen), true
		}
	}
	constraint = s.resolveAlias(constraint, seen)
	if matches, known := s.extendsType(typeMember{left, s}, constraint, seen, make(map[typeComparison]bool)); known {
		if matches {
			return s.resolveAlias(positive, seen), true
		}
		return s.resolveAlias(negative, seen), true
	}
	return name, true
}

type typeComparison struct {
	source typeMember
	target string
}

func (s *scope) extendsType(source typeMember, target string, seen map[aliasReference]bool, active map[typeComparison]bool) (bool, bool) {
	if target == "any" || target == "unknown" || source.name == target && (source.scope == s || primitiveType(target) != "") {
		return true, true
	}
	if fields, shape := objectTypeFields(target); shape {
		comparison := typeComparison{source, target}
		if active[comparison] {
			return true, true
		}
		active[comparison] = true
		defer delete(active, comparison)
		allKnown := true
		for key, expected := range fields {
			actual, exists := source.at(strconv.Quote(key), seen)
			if !exists {
				return false, source.scope.knownStructure(source.name) || primitiveType(source.name) != ""
			}
			actual.name = actual.scope.resolveAlias(actual.name, seen)
			matches, known := s.extendsType(actual, s.resolveAlias(expected, seen), seen, active)
			if !matches && known {
				return false, true
			}
			allKnown = allKnown && known
		}
		return allKnown, allKnown
	}
	if from, to := primitiveType(source.name), primitiveType(target); from != "" && to != "" {
		_, targetLiteral := literalPrimitive(target)
		return !targetLiteral && assignable(from, to), true
	}
	return false, false
}

func (s *scope) knownStructure(name string) bool {
	if _, shape := objectTypeFields(name); shape {
		return true
	}
	base, _ := typeReference(name)
	for current := s; current != nil; current = current.parent {
		if alias, exists := current.aliasAt(base); exists {
			return alias.object != nil
		}
	}
	return false
}

func primitiveType(name string) string {
	switch name {
	case "int", "number", "long", "bigint", "string", "boolean", "void", "null", "undefined", "unknown", "never":
		return name
	}
	value, _ := literalPrimitive(name)
	return value
}

func literalPrimitive(name string) (string, bool) {
	if _, err := strconv.Unquote(name); err == nil {
		return "string", true
	}
	if name == "true" || name == "false" {
		return "boolean", true
	}
	if _, err := strconv.ParseFloat(name, 64); err == nil {
		return "number", true
	}
	return "", false
}
