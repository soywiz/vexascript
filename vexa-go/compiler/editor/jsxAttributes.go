package editor

import (
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var jsxAttributePrefix = regexp.MustCompile(`(?:^|\s)([A-Za-z_][A-Za-z0-9_:-]*)?$`)

func (d *Document) jsxAttributeCompletions(position Position) []CompletionItem {
	if d.Analysis == nil {
		return nil
	}
	element, prefix := d.jsxOpeningAt(position)
	if element == nil {
		return nil
	}
	attributes, known := d.Analysis.JSXAttributes(element)
	if !known {
		return nil
	}
	present := make(map[string]bool)
	for _, value := range element.Attributes {
		if attribute, ok := value.(*syntax.JSXAttribute); ok {
			present[attribute.Name] = true
		}
	}
	items := make([]CompletionItem, 0)
	start := Position{position.Line, position.Character - len(prefix)}
	prefix = strings.ToLower(prefix)
	for _, attribute := range attributes {
		if !present[attribute.Name] && strings.HasPrefix(strings.ToLower(attribute.Name), prefix) {
			items = append(items, CompletionItem{Label: attribute.Name, Kind: 10, Detail: "JSX attribute: " + attribute.Type,
				SortText: "0-jsx-attribute-" + attribute.Name, InsertTextFormat: 2,
				TextEdit: &Edit{Range: Range{start, position}, NewText: attribute.Name + "={$1}"}})
		}
	}
	return items
}

func (d *Document) jsxOpeningAt(position Position) (*syntax.JSX, string) {
	offset := byteOffset(d.Source, position)
	var best *syntax.JSX
	var prefix string
	bestStart := -1
	for _, element := range d.Analysis.JSXElements {
		if !LSPRange(element).contains(position) {
			continue
		}
		start := byteOffset(d.Source, LSPRange(element).Start)
		nameEnd := start + 1 + len(element.TagName)
		if start <= bestStart || offset <= nameEnd || nameEnd >= len(d.Source) {
			continue
		}
		end := jsxTagEnd(d.Source[start:])
		if end < 0 || offset > start+end || inJSXAttributeValue(element, position) {
			continue
		}
		if match := jsxAttributePrefix.FindStringSubmatch(d.Source[nameEnd:offset]); match != nil {
			best, prefix, bestStart = element, match[1], start
		}
	}
	return best, prefix
}

func inJSXAttributeValue(element *syntax.JSX, position Position) bool {
	for _, node := range element.Attributes {
		switch attribute := node.(type) {
		case *syntax.JSXAttribute:
			if attribute.Value != nil && LSPRange(attribute.Value).contains(position) {
				return true
			}
		case *syntax.JSXContainer:
			if LSPRange(node).contains(position) {
				return true
			}
		}
	}
	return false
}
