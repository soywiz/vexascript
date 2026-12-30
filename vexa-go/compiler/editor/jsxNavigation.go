package editor

import (
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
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

func (d *Document) intrinsicJSXTagAt(position Position) (analysis.JSXProperty, Range) {
	var property analysis.JSXProperty
	var location Range
	if d.Analysis == nil {
		return property, location
	}
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if property.Declaration != nil || !LSPRange(node).contains(position) {
			return false
		}
		if element, ok := node.(*syntax.JSX); ok && element.Reference == nil {
			start := LSPRange(element).Start
			start.Character++
			span := Range{start, Position{start.Line, start.Character + len(utf16.Encode([]rune(element.TagName)))}}
			if span.contains(position) {
				property = d.Analysis.JSXElementDeclaration(element.TagName)
				location = span
				return false
			}
		}
		return true
	}, nil)
	return property, location
}

// openingJSXReference returns the corresponding opening tag position for a
// cursor on a closing component name.
func (d *Document) openingJSXReference(position Position) (Position, Range, bool) {
	offset := byteOffset(d.Source, position)
	var opening Position
	var closing Range
	found := false
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if found || !LSPRange(node).contains(position) {
			return false
		}
		element, ok := node.(*syntax.JSX)
		if !ok || element.SelfClosing || element.Reference == nil {
			return true
		}
		start, end := element.Range.Start.Offset, element.Range.End.Offset
		if end > len(d.Source) || start < 0 || start >= end {
			return true
		}
		raw := d.Source[start:end]
		marker := strings.LastIndex(raw, "</")
		if marker < 0 {
			return true
		}
		match := jsxClosingTag.FindStringSubmatchIndex(raw[marker:])
		if match == nil || raw[marker+match[2]:marker+match[3]] != element.TagName {
			return true
		}
		nameStart, nameEnd := start+marker+match[2], start+marker+match[3]
		if offset < nameStart || offset > nameEnd {
			return true
		}
		content := []byte(d.Source)
		closing = Range{sourcePosition(content, nameStart), sourcePosition(content, nameEnd)}
		opening = sourcePosition(content, element.Reference.Location().Start.Offset+offset-nameStart)
		found = true
		return false
	}, nil)
	return opening, closing, found
}

func (d *Document) resolveJsxDefinition(position Position) *Location {
	property, _ := d.intrinsicJSXTagAt(position)
	if property.Declaration == nil {
		property, _ = d.jsxAttributeAt(position)
	}
	if property.Declaration == nil {
		return nil
	}
	uri := d.URI
	if property.SourcePath != "" {
		uri = URI(property.SourcePath)
	}
	return &Location{uri, LSPRange(property.Declaration)}
}
