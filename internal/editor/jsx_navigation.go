package editor

import (
	"unicode/utf16"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

func (d *Document) jsxAttributeAt(position Position) (analysis.JSXProperty, Range) {
	var result analysis.JSXProperty
	var location Range
	if d.Analysis == nil {
		return result, location
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if result.Declaration != nil || !LSPRange(node).contains(position) {
			return false
		}
		if element, ok := node.(*syntax.JSX); ok {
			for _, property := range element.Attributes {
				attribute, ok := property.(*syntax.JSXAttribute)
				if !ok {
					continue
				}
				start := LSPRange(attribute).Start
				span := Range{start, Position{start.Line, start.Character + len(utf16.Encode([]rune(attribute.Name)))}}
				if span.contains(position) {
					result = d.Analysis.JSXAttributeDeclaration(element, attribute.Name)
					location = span
					return false
				}
			}
		}
		return true
	}, nil)
	return result, location
}
