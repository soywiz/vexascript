package editor

import (
	"regexp"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var deprecatedTag = regexp.MustCompile(`@deprecated\b`)

func hasDeprecatedResolvedDocumentation(declaration syntax.Node) bool {
	var comments []lexer.Comment
	switch node := declaration.(type) {
	case *syntax.Method:
		comments = node.Comments
	case *syntax.InterfaceMethod:
		comments = node.Comments
	}
	return deprecatedTag.MatchString(readDocumentation(comments))
}
