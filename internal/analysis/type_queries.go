package analysis

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (s *scope) typeQuery(name, reference string, seen map[aliasReference]bool) string {
	if member, found := s.queriedType(reference, seen); found {
		return member.scope.resolveAlias(member.name, seen)
	}
	return name
}

func (s *scope) queriedType(reference string, seen map[aliasReference]bool) (typeMember, bool) {
	parts := strings.Split(reference, ".")
	member := s.queryValueType(parts[0])
	if member.name == "" || member.name == "any" || strings.HasPrefix(member.name, "typeof ") {
		return typeMember{}, false
	}
	for _, property := range parts[1:] {
		var exists bool
		member, exists = member.at(strconv.Quote(property), seen)
		if !exists {
			return typeMember{}, false
		}
	}
	return member, true
}

func (s *scope) queryValueType(name string) typeMember {
	for current := s; current != nil; current = current.parent {
		if binding := current.names[name]; binding != nil {
			if binding.member.scope != nil {
				return binding.member
			}
			if declared, ok := binding.Declaration.(*syntax.Variable); ok && binding.Type == "object" && declared.TypeAnnotation != nil {
				return typeMember{name: declared.TypeAnnotation.Name, scope: current}
			}
			return typeMember{name: binding.Type, scope: current}
		}
		if current.lookupValue != nil {
			if result := current.lookupValue(name); result.Type != "" {
				if result.member.scope != nil {
					return result.member
				}
				return typeMember{name: result.Type, scope: current}
			}
		}
	}
	return typeMember{}
}

type typeMember struct {
	name   string
	scope  *scope
	method *syntax.InterfaceMethod
}

func (r *Result) expressionMember(source syntax.Node, property string, s *scope) (typeMember, bool) {
	member := r.expressionType(source, s)
	if member.scope == nil {
		return typeMember{}, false
	}
	return member.at(strconv.Quote(property), make(map[aliasReference]bool))
}

func (r *Result) expressionType(source syntax.Node, s *scope) typeMember {
	if member := r.typeMembers[source]; member.scope != nil {
		return member
	}
	valueType := r.Types[source]
	if valueType == "any" || valueType == "" {
		return typeMember{}
	}
	if name, ok := source.(*syntax.Identifier); ok && valueType == "object" {
		return s.queryValueType(name.Name)
	}
	return typeMember{name: valueType, scope: s}
}

func (member typeMember) at(index string, seen map[aliasReference]bool) (typeMember, bool) {
	if argument, exists := member.scope.typeParameter(member.name); exists {
		return argument.at(index, seen)
	}
	if reference, query := strings.CutPrefix(member.name, "typeof "); query {
		if resolved, exists := member.scope.queriedType(reference, seen); exists {
			return resolved.at(index, seen)
		}
	}
	if text, exists := indexedMember(member.name, index); exists {
		return typeMember{name: text, scope: member.scope}, true
	}
	base, args := typeReference(member.name)
	for owner := member.scope; owner != nil; owner = owner.parent {
		alias, exists := owner.aliasAt(base)
		if !exists {
			continue
		}
		origin, valid := alias.specialize(member.scope, args, seen)
		if !valid {
			continue
		}
		reference := alias.reference(origin)
		if reference.active(seen) {
			return typeMember{}, false
		}
		seen[reference] = true
		defer delete(seen, reference)
		if alias.object != nil {
			return alias.interfaceMember(index, origin, seen)
		}
		return (typeMember{name: alias.target, scope: origin}).at(index, seen)
	}
	if normalized := member.scope.resolveAlias(member.name, seen); normalized != member.name {
		return (typeMember{name: normalized, scope: member.scope}).at(index, seen)
	}
	return typeMember{}, false
}

func (alias typeAlias) interfaceMember(index string, origin *scope, seen map[aliasReference]bool) (typeMember, bool) {
	name := propertyKey(index)
	for _, child := range alias.object.Members {
		switch property := child.(type) {
		case *syntax.InterfaceProperty:
			if propertyKey(property.Name.Name) != name {
				continue
			}
			target := property.TypeAnnotation.Name
			if property.Optional {
				target += " | undefined"
			}
			return typeMember{name: target, scope: origin}, true
		case *syntax.InterfaceMethod:
			if !property.Computed && propertyKey(property.Name.Name) == name {
				return typeMember{name: "function", scope: origin, method: property}, true
			}
		}
	}
	for _, parent := range alias.object.ExtendsTypes {
		if result, exists := (typeMember{name: parent.Name, scope: origin}).at(index, seen); exists {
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
	source := s.scopedArgument(left, seen)
	if variable, inferred := strings.CutPrefix(constraint, "(infer "); inferred {
		if variable, array := strings.CutSuffix(variable, ")[]"); array && typeIdentifier(variable) {
			if element, array := strings.CutSuffix(source.scope.resolveAlias(source.name, seen), "[]"); array {
				return s.resolveAlias(substituteTypeNames(positive, map[string]string{variable: element}), seen), true
			}
			return s.resolveAlias(negative, seen), true
		}
	}
	constraint = s.resolveAlias(constraint, seen)
	if matches, known := s.extendsType(source, constraint, seen, make(map[typeComparison]bool)); known {
		if matches {
			return s.resolveAlias(positive, seen), true
		}
		return s.resolveAlias(negative, seen), true
	}
	return s.substituteArguments(name, seen), true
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
				return false, source.knownStructure(seen) || primitiveType(source.scope.resolveAlias(source.name, seen)) != ""
			}
			matches, known := s.extendsType(actual, s.resolveAlias(expected, seen), seen, active)
			if !matches && known {
				return false, true
			}
			allKnown = allKnown && known
		}
		return allKnown, allKnown
	}
	normalized := source.scope.resolveAlias(source.name, seen)
	if normalized == target && (source.scope == s || primitiveType(target) != "") {
		return true, true
	}
	if from, to := primitiveType(normalized), primitiveType(target); from != "" && to != "" {
		_, targetLiteral := literalPrimitive(target)
		return !targetLiteral && assignable(from, to), true
	}
	return false, false
}

func (member typeMember) knownStructure(seen map[aliasReference]bool) bool {
	if argument, exists := member.scope.typeParameter(member.name); exists {
		return argument.knownStructure(seen)
	}
	if _, shape := objectTypeFields(member.name); shape {
		return true
	}
	base, _ := typeReference(member.name)
	for current := member.scope; current != nil; current = current.parent {
		if alias, exists := current.aliasAt(base); exists {
			if alias.object != nil {
				return true
			}
			break
		}
	}
	_, shape := objectTypeFields(member.scope.resolveAlias(member.name, seen))
	return shape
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
