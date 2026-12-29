package editor

import (
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var documentationParameterPattern = regexp.MustCompile(`\[([A-Za-z_][A-Za-z0-9_]*)\]`)

// documentationParameterAt resolves a reference in a comment to its parameter.
func (d *Document) documentationParameterAt(position Position) (*syntax.Identifier, Range) {
	var parameter *syntax.Identifier
	var location Range
	d.walkDocumentedParameters(func(name *syntax.Identifier, comments []lexer.Comment) bool {
		for _, span := range documentationReferences(name.Name, comments) {
			if span.contains(position) {
				parameter, location = name, span
				return false
			}
		}
		return true
	})
	return parameter, location
}

func (d *Document) documentationParameterReferences(name *syntax.Identifier) []Range {
	var references []Range
	d.walkDocumentedParameters(func(parameter *syntax.Identifier, comments []lexer.Comment) bool {
		if parameter != name {
			return true
		}
		references = documentationReferences(name.Name, comments)
		return false
	})
	return references
}

func (d *Document) walkDocumentedParameters(visit func(*syntax.Identifier, []lexer.Comment) bool) {
	keepWalking := true
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !keepWalking {
			return false
		}
		var parameters []*syntax.Parameter
		var comments []lexer.Comment
		switch declaration := node.(type) {
		case *syntax.Function:
			parameters, comments = declaration.Parameters, declaration.Comments
		case *syntax.Method:
			parameters, comments = declaration.Parameters, declaration.Comments
		case *syntax.InterfaceMethod:
			parameters, comments = declaration.Parameters, declaration.Comments
		}
		if len(comments) > 0 {
			for _, parameter := range parameters {
				for _, name := range syntax.BindingIdentifiers(parameter.Name) {
					if !visit(name, comments) {
						keepWalking = false
						return false
					}
				}
			}
		}
		return true
	}, nil)
}

func documentationReferences(name string, comments []lexer.Comment) []Range {
	var references []Range
	for _, comment := range comments {
		text := comment.Value.String()
		if !strings.HasPrefix(text, "///") && !strings.HasPrefix(text, "/**") {
			continue
		}
		for _, match := range documentationParameterPattern.FindAllStringSubmatchIndex(text, -1) {
			if text[match[2]:match[3]] != name {
				continue
			}
			prefix := text[:match[2]]
			line := comment.Range.Start.Line + strings.Count(prefix, "\n")
			column := comment.Range.Start.Column
			if previousLineEnd := strings.LastIndexByte(prefix, '\n'); previousLineEnd >= 0 {
				column = 0
				prefix = prefix[previousLineEnd+1:]
			}
			column += len(utf16.Encode([]rune(prefix)))
			references = append(references, Range{Position{line, column}, Position{line, column + len(name)}})
		}
	}
	return references
}
