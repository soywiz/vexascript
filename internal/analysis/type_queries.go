package analysis

import (
	"strconv"
	"strings"
)

func (s *scope) typeQuery(name, reference string, seen map[aliasReference]bool) string {
	parts := strings.Split(reference, ".")
	valueType := s.queryValueType(parts[0])
	if valueType == "" || valueType == "any" || strings.HasPrefix(valueType, "typeof ") {
		return name
	}
	resolved := s.resolveAlias(valueType, seen)
	for _, member := range parts[1:] {
		value, exists := indexedMember(resolved, strconv.Quote(member))
		if !exists {
			return name
		}
		resolved = s.resolveAlias(value, seen)
	}
	return resolved
}

func (s *scope) queryValueType(name string) string {
	for current := s; current != nil; current = current.parent {
		if binding := current.names[name]; binding != nil {
			return binding.Type
		}
		if current.lookupValue != nil {
			if result := current.lookupValue(name); result != "" {
				return result
			}
		}
	}
	return ""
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
	if key, err := strconv.Unquote(index); err == nil {
		index = key
	}
	fields, _ := objectTypeFields(source)
	member, exists := fields[index]
	return member, exists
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
		if unquoted, err := strconv.Unquote(key); err == nil {
			key = unquoted
		}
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
	if matches, known := s.extendsType(left, constraint, seen); known {
		if matches {
			return s.resolveAlias(positive, seen), true
		}
		return s.resolveAlias(negative, seen), true
	}
	return name, true
}

func (s *scope) extendsType(source, target string, seen map[aliasReference]bool) (bool, bool) {
	if source == target || target == "any" || target == "unknown" {
		return true, true
	}
	if fields, shape := objectTypeFields(target); shape {
		from, known := objectTypeFields(source)
		if !known {
			return false, primitiveType(source) != ""
		}
		allKnown := true
		for key, expected := range fields {
			actual, exists := from[key]
			if !exists {
				return false, true
			}
			matches, known := s.extendsType(s.resolveAlias(actual, seen), s.resolveAlias(expected, seen), seen)
			if !matches && known {
				return false, true
			}
			allKnown = allKnown && known
		}
		return allKnown, allKnown
	}
	if from, to := primitiveType(source), primitiveType(target); from != "" && to != "" {
		_, targetLiteral := literalPrimitive(target)
		return !targetLiteral && assignable(from, to), true
	}
	return false, false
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
