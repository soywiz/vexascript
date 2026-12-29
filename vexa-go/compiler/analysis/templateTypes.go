package analysis

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

type templateTypePart struct {
	text        string
	placeholder bool
}

func templateTypeParts(name string) ([]templateTypePart, bool) {
	body, startsTemplate := strings.CutPrefix(name, "`")
	body, endsTemplate := strings.CutSuffix(body, "`")
	if !startsTemplate || !endsTemplate {
		return nil, false
	}
	var parts []templateTypePart
	for {
		text, remaining, placeholder := strings.Cut(body, "${")
		if text != "" {
			parts = append(parts, templateTypePart{text: text})
		}
		if !placeholder {
			break
		}
		close := topLevelTypeIndex(remaining, "}")
		if close < 0 {
			return nil, false
		}
		parts = append(parts, templateTypePart{text: strings.TrimSpace(remaining[:close]), placeholder: true})
		body = remaining[close+1:]
	}
	return parts, true
}

func (s *scope) templateLiteralType(name string, seen map[aliasReference]bool) (string, bool) {
	parts, valid := templateTypeParts(name)
	if !valid {
		return "", false
	}
	variants := []string{""}
	for _, part := range parts {
		if !part.placeholder {
			for i := range variants {
				variants[i] += part.text
			}
			continue
		}
		values := templateLiteralValues(s.resolveAlias(part.text, seen))
		if len(values) == 0 {
			return "string", true
		}
		var next []string
		for _, prefix := range variants {
			for _, value := range values {
				next = append(next, prefix+value)
			}
		}
		variants = uniqueTemplateVariants(next)
	}
	for i, variant := range variants {
		variants[i] = quoteTypeString(variant)
	}
	return strings.Join(variants, " | "), true
}

func uniqueTemplateVariants(variants []string) []string {
	if len(variants) < 2 {
		return variants
	}
	known := make(map[string]bool, len(variants))
	return slices.DeleteFunc(variants, func(variant string) bool {
		duplicate := known[variant]
		known[variant] = true
		return duplicate
	})
}

func templateLiteralValues(name string) []string {
	var values []string
	for _, member := range splitTypeList(unparenthesizedType(name), '|') {
		if value, err := strconv.Unquote(member); err == nil {
			values = append(values, value)
		} else if member == "true" || member == "false" {
			values = append(values, member)
		} else if _, err := strconv.ParseFloat(member, 64); err == nil {
			values = append(values, member)
		} else {
			return nil
		}
	}
	return values
}

func quoteTypeString(value string) string {
	quoted, _ := lexer.Text(utf16.Encode([]rune(value))).MarshalJSON()
	return string(quoted)
}

func (s *scope) templateInference(value, constraint string, seen map[aliasReference]bool) map[string]string {
	parts, valid := templateTypeParts(constraint)
	if !valid {
		return nil
	}
	var pattern strings.Builder
	var names []string
	pattern.WriteByte('^')
	for _, part := range parts {
		if !part.placeholder {
			pattern.WriteString(regexp.QuoteMeta(part.text))
			continue
		}
		if inferred, ok := strings.CutPrefix(part.text, "infer "); ok {
			name, _, _ := strings.Cut(inferred, " extends ")
			if typeIdentifier(name) {
				names = append(names, name)
				pattern.WriteString("([^\\r\\n\\x{2028}\\x{2029}]+?)")
				continue
			}
		}
		switch part.text {
		case "string", "number", "bigint", "boolean":
			pattern.WriteString("[^\\r\\n\\x{2028}\\x{2029}]*?")
		default:
			options := templateLiteralValues(s.resolveAlias(part.text, seen))
			if len(options) == 0 {
				return nil
			}
			for i := range options {
				options[i] = regexp.QuoteMeta(options[i])
			}
			pattern.WriteString("(?:" + strings.Join(options, "|") + ")")
		}
	}
	pattern.WriteByte('$')
	expression, err := regexp.Compile(pattern.String())
	if err != nil {
		return nil
	}
	match := expression.FindStringSubmatch(value)
	if match == nil {
		return nil
	}
	bindings := make(map[string]string, len(names))
	for i, name := range names {
		bindings[name] = quoteTypeString(match[i+1])
	}
	return bindings
}
