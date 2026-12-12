package editor

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

var literalOpeningQuote = regexp.MustCompile(`(["'])[^"']*$`)

func (d *Document) literalCompletions(position Position) ([]CompletionItem, bool) {
	var assignment, comparison *syntax.Binary
	for _, binary := range d.Analysis.LiteralContexts {
		if binary.Operator == "=" {
			if _, identifier := binary.Left.(*syntax.Identifier); identifier && LSPRange(binary).contains(position) &&
				(assignment == nil || rangeSize(LSPRange(binary)) <= rangeSize(LSPRange(assignment))) {
				assignment = binary
			}
		} else if target := LSPRange(binary.Right); target.contains(position) &&
			(comparison == nil || rangeSize(target) <= rangeSize(LSPRange(comparison.Right))) {
			comparison = binary
		}
	}
	if assignment == nil && comparison == nil {
		return []CompletionItem{}, false
	}
	quoted := d.insideLiteralQuotes(position)
	var items []CompletionItem
	seen := make(map[string]bool)
	for _, binary := range []*syntax.Binary{assignment, comparison} {
		if binary == nil {
			continue
		}
		for _, literal := range d.Analysis.LiteralTypes(binary.Left) {
			label := literal
			if value, err := strconv.Unquote(literal); err == nil {
				label = value
			}
			if seen[label] {
				continue
			}
			seen[label] = true
			insert := literal
			if quoted {
				insert = label
			}
			items = append(items, CompletionItem{Label: label, Kind: 12, Detail: "Allowed value: " + literal, InsertText: insert, SortText: "0-literal-" + label})
		}
	}
	return items, quoted
}

func (d *Document) insideLiteralQuotes(position Position) bool {
	line := byteOffset(d.Source, Position{Line: position.Line})
	offset := byteOffset(d.Source, position)
	if offset < line {
		return false
	}
	match := literalOpeningQuote.FindStringSubmatch(d.Source[line:offset])
	after, _, _ := strings.Cut(d.Source[offset:], "\n")
	return match != nil && strings.Contains(after, match[1])
}
