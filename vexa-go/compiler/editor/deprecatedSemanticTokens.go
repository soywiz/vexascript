package editor

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

func hasDeprecatedResolvedDocumentation(declaration syntax.Node) bool {
	return documentationContainsDeprecatedTag(readDocumentationFromNamedNode(declaration))
}
