package analysis

import (
	"strings"
	"unicode"
)

func splitTypeList(text string, separator rune) []string {
	if !strings.ContainsRune(text, separator) {
		return []string{strings.TrimSpace(text)}
	}
	var parts []string
	start := 0
	walkTopLevelType(text, func(index int, ch rune) bool {
		if ch == separator {
			parts = append(parts, strings.TrimSpace(text[start:index]))
			start = index + 1
		}
		return true
	})
	return append(parts, strings.TrimSpace(text[start:]))
}

func arrayType(text string) (element string, readOnly, array bool) {
	element, array = strings.CutSuffix(text, "[]")
	if !array || arrayElementNeedsParens(element) {
		return "", false, false
	}
	element, readOnly = strings.CutPrefix(element, "readonly ")
	if element == "" {
		return "", false, false
	}
	return unparenthesizedType(element), readOnly, true
}

func arrayElementNeedsParens(element string) bool {
	return topLevelTypeIndex(element, "|") >= 0 || topLevelTypeIndex(element, "&") >= 0 ||
		topLevelTypeIndex(element, "=>") >= 0 || topLevelTypeIndex(element, " extends ") >= 0
}

func arrayTypeName(element string, readOnly bool) string {
	if arrayElementNeedsParens(element) {
		element = "(" + element + ")"
	}
	if readOnly {
		return "readonly " + element + "[]"
	}
	return element + "[]"
}

func walkTopLevelType(text string, visit func(int, rune) bool) {
	depth := 0
	var quote rune
	escaped := false
	for index, ch := range text {
		if quote != 0 {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == quote {
				quote = 0
			}
			continue
		}
		if depth == 0 && !visit(index, ch) {
			return
		}
		switch ch {
		case '"', '\'', '`':
			quote = ch
		case '(', '[', '{', '<':
			depth++
		case ')', ']', '}', '>':
			if ch != '>' || index == 0 || text[index-1] != '=' {
				depth = max(0, depth-1)
			}
		}
	}
}

func substituteTypeNames(text string, replacements map[string]string) string {
	if len(replacements) == 0 {
		return text
	}
	return rewriteTypeNames(text, func(name string) (string, bool) {
		replacement, exists := replacements[name]
		return replacement, exists
	})
}

func rewriteTypeNames(text string, replace func(string) (string, bool)) string {
	var result strings.Builder
	var quote rune
	escaped := false
	start, copied := -1, 0
	flush := func(end int) {
		if start < 0 {
			return
		}
		identifier := text[start:end]
		if replacement, ok := replace(identifier); ok && replacement != identifier && !typeLabel(text, start, end) {
			result.WriteString(text[copied:start])
			result.WriteString(replacement)
			copied = end
		}
		start = -1
	}
	for index, ch := range text {
		if quote != 0 {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '_' || ch == '$' || unicode.IsLetter(ch) || unicode.IsDigit(ch) {
			if start < 0 {
				start = index
			}
			continue
		}
		flush(index)
		if ch == '"' || ch == '\'' || ch == '`' {
			quote = ch
		}
	}
	flush(len(text))
	if copied == 0 {
		return text
	}
	result.WriteString(text[copied:])
	return result.String()
}

// A property or parameter can have the same spelling as a type parameter.
// A colon after the true branch of a conditional does not introduce a field.
func typeLabel(text string, start, end int) bool {
	left := strings.TrimRightFunc(text[:start], unicode.IsSpace)
	if strings.HasSuffix(left, ".") && !strings.HasSuffix(left, "...") {
		return true
	}
	right := strings.TrimLeftFunc(text[end:], unicode.IsSpace)
	if strings.HasPrefix(right, "?") {
		right = strings.TrimLeftFunc(right[1:], unicode.IsSpace)
	}
	return strings.HasPrefix(right, ":") && !strings.HasSuffix(left, "?")
}

func tupleElements(name string) ([]string, bool) {
	name = strings.TrimPrefix(name, "readonly ")
	if !strings.HasPrefix(name, "[") || !strings.HasSuffix(name, "]") || topLevelTypeIndex(name[1:], "]") != len(name)-2 {
		return nil, false
	}
	inner := name[1 : len(name)-1]
	if inner == "" {
		return nil, true
	}
	elements := splitTypeList(inner, ',')
	for i, element := range elements {
		colon := topLevelTypeIndex(element, ":")
		if colon < 0 {
			continue
		}
		label := strings.TrimSpace(element[:colon])
		label, rest := strings.CutPrefix(label, "...")
		label, optional := strings.CutSuffix(label, "?")
		if !typeIdentifier(label) {
			continue
		}
		value := strings.TrimSpace(element[colon+1:])
		if optional {
			value = joinedTypeUnion([]string{value, "undefined"})
		}
		if rest {
			value = "..." + value
		}
		elements[i] = value
	}
	return elements, true
}
