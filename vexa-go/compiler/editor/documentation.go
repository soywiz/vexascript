package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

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
	if len(lines) > 0 {
		return strings.TrimSpace(strings.Join(lines, "\n"))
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
			return strings.TrimSpace(strings.Join(lines, "\n"))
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
