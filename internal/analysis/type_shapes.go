package analysis

import (
	"strings"
	"unicode"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

func splitTypeList(text string, separator rune) []string {
	var parts []string
	start, depth := 0, 0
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
		switch ch {
		case '"', '\'', '`':
			quote = ch
		case '(', '[', '{', '<':
			depth++
		case ')', ']', '}', '>':
			if ch != '>' || index == 0 || text[index-1] != '=' {
				depth = max(0, depth-1)
			}
		default:
			if ch == separator && depth == 0 {
				parts = append(parts, strings.TrimSpace(text[start:index]))
				start = index + 1
			}
		}
	}
	return append(parts, strings.TrimSpace(text[start:]))
}

func substituteTypeNames(text string, replacements map[string]string) string {
	var result strings.Builder
	var name strings.Builder
	var quote rune
	escaped := false
	flush := func() {
		if name.Len() == 0 {
			return
		}
		if replacement, ok := replacements[name.String()]; ok {
			result.WriteString(replacement)
		} else {
			result.WriteString(name.String())
		}
		name.Reset()
	}
	for _, ch := range text {
		if quote != 0 {
			result.WriteRune(ch)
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
			name.WriteRune(ch)
			continue
		}
		flush()
		if ch == '"' || ch == '\'' || ch == '`' {
			quote = ch
		}
		result.WriteRune(ch)
	}
	flush()
	return result.String()
}

func (r *Result) expressionAssignable(expression syntax.Node, from, to string) bool {
	if assignable(from, to) {
		return true
	}
	if alternatives := splitTypeList(to, '|'); len(alternatives) > 1 {
		for _, alternative := range alternatives {
			if r.expressionAssignable(expression, from, alternative) {
				return true
			}
		}
		return false
	}
	if parts := splitTypeList(to, '&'); len(parts) > 1 {
		for _, part := range parts {
			if !r.expressionAssignable(expression, from, part) {
				return false
			}
		}
		return true
	}
	if literal, ok := expression.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
		quoted, _ := literal.Value.(lexer.Text).MarshalJSON()
		return string(quoted) == to
	}
	if array, ok := expression.(*syntax.Array); ok && strings.HasPrefix(to, "[") && strings.HasSuffix(to, "]") {
		var expected []string
		if inner := to[1 : len(to)-1]; inner != "" {
			expected = splitTypeList(inner, ',')
		}
		if len(array.Elements) != len(expected) {
			return false
		}
		for i, element := range array.Elements {
			target := expected[i]
			if label, typeName, named := strings.Cut(target, ":"); named && typeIdentifier(strings.TrimSpace(label)) {
				target = strings.TrimSpace(typeName)
			}
			if !r.expressionAssignable(element, r.Types[element], target) {
				return false
			}
		}
		return true
	}
	return false
}
