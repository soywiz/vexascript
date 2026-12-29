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
			lines = append(lines, strings.TrimSpace(strings.TrimPrefix(comment, "///")))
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
				lines[i] = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
			}
			return strings.TrimSpace(strings.Join(lines, "\n"))
		}
	}
	return ""
}
