package editor

import (
	"regexp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var deprecatedTag = regexp.MustCompile(`(?m)^\s*@deprecated\b`)

func documentationContainsDeprecatedTag(text string) bool {
	return deprecatedTag.MatchString(text)
}

func readDocumentationFromNamedNode(declaration syntax.Node) string {
	switch node := declaration.(type) {
	case *syntax.Method:
		return readDocumentation(node.Comments)
	case *syntax.InterfaceMethod:
		return readDocumentation(node.Comments)
	case *syntax.PrimaryParameter:
		return readDocumentation(node.Comments)
	case *syntax.Field:
		return readDocumentation(node.Comments)
	case *syntax.InterfaceProperty:
		return readDocumentation(node.Comments)
	}
	return ""
}

func readDocumentation(comments []lexer.Comment) string {
	var lines []string
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
		if strings.HasPrefix(comment, "///") {
			lines = append(lines, documentationLine(strings.TrimPrefix(comment, "///")))
		} else if len(lines) > 0 {
			break
		}
	}
	slices.Reverse(lines)
	if text := strings.TrimSpace(strings.Join(lines, "\n")); text != "" {
		return text
	}
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
		if strings.HasPrefix(comment, "/**") {
			raw := strings.TrimSuffix(strings.TrimPrefix(comment, "/**"), "*/")
			lines := strings.Split(raw, "\n")
			for i, line := range lines {
				if text, marked := strings.CutPrefix(strings.TrimSpace(line), "*"); marked {
					lines[i] = documentationLine(text)
				} else {
					lines[i] = strings.TrimRight(line, " \t\r")
				}
			}
			if text := strings.TrimSpace(strings.Join(lines, "\n")); text != "" {
				return text
			}
		}
	}
	return ""
}

// Strip one separator after the marker and keep indentation inside examples.
func documentationLine(text string) string {
	if len(text) > 0 && (text[0] == ' ' || text[0] == '\t') {
		text = text[1:]
	}
	return strings.TrimRight(text, " \t\r")
}
