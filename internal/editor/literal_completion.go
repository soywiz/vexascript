package editor

import (
	"fmt"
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

func (w Workspace) objectValueCompletions(d *Document, position Position, offset int) []CompletionItem {
	after := strings.TrimSpace(d.Source[offset:])
	before := strings.TrimSpace(d.Source[:offset])
	if d.Program == nil && strings.HasSuffix(before, ":") &&
		(strings.HasPrefix(after, "}") || strings.HasPrefix(after, ",")) {
		d = OpenWithImports(d.URI, d.Source[:offset]+"null"+d.Source[offset:], w.openProgram)
	}
	if d.Program == nil || d.Analysis == nil {
		return nil
	}
	var entry *syntax.ObjectEntry
	syntax.Walk(d.Program, func(node syntax.Node) {
		if property, ok := node.(*syntax.ObjectEntry); ok && !property.Computed && property.Value != nil &&
			LSPRange(property.Value).contains(position) && (entry == nil || rangeSize(LSPRange(property)) < rangeSize(LSPRange(entry))) {
			entry = property
		}
	})
	if entry == nil {
		return nil
	}
	key, ok := entry.Key.(*syntax.Identifier)
	if !ok {
		return nil
	}
	var items []CompletionItem
	for _, literal := range d.Analysis.ObjectValueLiteralTypes(entry) {
		value, err := strconv.Unquote(literal)
		if err != nil {
			continue
		}
		item := CompletionItem{Label: value, Kind: 12, Detail: "String literal value for " + key.Name,
			InsertText: strconv.Quote(value), SortText: fmt.Sprintf("0-%04d-%s", len(items), value)}
		if candidate, ok := entry.Value.(*syntax.Literal); ok && d.insideLiteralQuotes(position) {
			span := LSPRange(candidate)
			span.Start.Character++
			span.End.Character--
			item.TextEdit = &Edit{Range: span, NewText: value}
		}
		items = append(items, item)
	}
	return items
}
