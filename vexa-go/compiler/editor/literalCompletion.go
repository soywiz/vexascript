package editor

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var literalOpeningQuote = regexp.MustCompile(`(["'])[^"']*$`)

func (d *Document) literalCompletions(position Position) ([]CompletionItem, bool) {
	var assignment, comparison *syntax.Binary
	for _, binary := range d.Analysis.LiteralContexts {
		if binary.Operator == "=" {
			if LSPRange(binary.Right).contains(position) && (assignment == nil || rangeSize(LSPRange(binary)) <= rangeSize(LSPRange(assignment))) {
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

func (w Workspace) objectCompletions(d *Document, position Position, offset int) []CompletionItem {
	after := strings.TrimSpace(d.Source[offset:])
	before := strings.TrimSpace(d.Source[:offset])
	if d.Program == nil && strings.HasSuffix(before, ":") &&
		(strings.HasPrefix(after, "}") || strings.HasPrefix(after, ",")) {
		d = OpenWithImports(d.URI, d.Source[:offset]+"null"+d.Source[offset:], w.openProgram)
	}
	if d.Program == nil || d.Analysis == nil {
		return nil
	}
	var object *syntax.Object
	syntax.Walk(d.Program, func(node syntax.Node) {
		if candidate, ok := node.(*syntax.Object); ok && LSPRange(candidate).contains(position) &&
			(object == nil || rangeSize(LSPRange(candidate)) < rangeSize(LSPRange(object))) {
			object = candidate
		}
	})
	if object == nil {
		return nil
	}
	fields, contextual := d.Analysis.ObjectCompletionFields(object)
	if !contextual {
		return nil
	}
	used := make(map[string]bool)
	for _, property := range object.Properties {
		entry, ok := property.(*syntax.ObjectEntry)
		if !ok || entry.Computed {
			continue
		}
		name := objectCompletionKey(entry.Key)
		if entry.Value != nil && LSPRange(entry.Value).contains(position) && !LSPRange(entry.Key).contains(position) {
			return d.objectValueCompletions(entry, name, position)
		}
		if !LSPRange(entry.Key).contains(position) {
			used[name] = true
		}
	}
	items := make([]CompletionItem, 0)
	for _, field := range fields {
		if !used[field.Name] {
			items = append(items, CompletionItem{
				Label: field.Name, Kind: 5, Detail: "Object property: " + field.Type, InsertText: field.Name + ": ",
				SortText: fmt.Sprintf("0-%04d-%s", len(items), field.Name),
				Command:  &CompletionCommand{"Trigger suggest", "editor.action.triggerSuggest"},
			})
		}
	}
	return items
}

func (d *Document) objectValueCompletions(entry *syntax.ObjectEntry, name string, position Position) []CompletionItem {
	choices, known := d.Analysis.ObjectValueChoices(entry)
	if !known {
		return []CompletionItem{}
	}
	quoted := d.insideLiteralQuotes(position)
	items := make([]CompletionItem, 0)
	add := func(label, insert, detail string, kind int) {
		item := CompletionItem{Label: label, Kind: kind, Detail: detail + " for " + name,
			InsertText: insert, SortText: fmt.Sprintf("0-%04d-%s", len(items), label)}
		if quoted {
			span := LSPRange(entry.Value)
			span.Start.Character++
			span.End.Character--
			item.TextEdit = &Edit{Range: span, NewText: label}
		}
		items = append(items, item)
	}
	for _, choice := range choices {
		if value, err := strconv.Unquote(choice.Type); err == nil {
			add(value, strconv.Quote(value), "String literal value", 12)
			continue
		}
		if quoted {
			continue
		}
		switch {
		case choice.Enum != nil:
			for _, member := range choice.Enum.Members {
				item := choice.Enum.Name.Name + "." + member.Name.Name
				add(member.Name.Name, item, "Enum value: "+item, 20)
			}
		case choice.Type == "true" || choice.Type == "false":
			add(choice.Type, choice.Type, "Boolean literal value", 12)
		default:
			insert := choice.Type
			if _, err := strconv.ParseInt(insert, 10, 64); err != nil {
				if value, err := strconv.ParseFloat(insert, 64); err == nil {
					insert = strconv.FormatFloat(value, 'g', -1, 64)
				}
			}
			add(choice.Type, insert, "Numeric literal value", 12)
		}
	}
	return items
}

func objectCompletionKey(node syntax.Node) string {
	switch key := node.(type) {
	case *syntax.Identifier:
		return key.Name
	case *syntax.Literal:
		return fmt.Sprint(key.Value)
	default:
		return ""
	}
}

func (d *Document) contextualObjectProperty(position Position) (*Hover, *Location) {
	if d.Analysis == nil {
		return nil, nil
	}
	var hover *Hover
	var target *Location
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if hover != nil || !LSPRange(node).contains(position) {
			return false
		}
		if object, ok := node.(*syntax.Object); ok {
			for _, property := range object.Properties {
				entry, ok := property.(*syntax.ObjectEntry)
				if !ok || !LSPRange(entry.Key).contains(position) {
					continue
				}
				if entry.Computed {
					if _, known := staticFieldKey(entry.Key, true); !known {
						continue
					}
				}
				name := objectCompletionKey(entry.Key)
				label, source, declaration := d.Analysis.ContextualProperty(object, name)
				if label != "" {
					hover = markdownHover(name+": "+label, "", LSPRange(entry.Key))
				}
				if source != "" && declaration != nil {
					target = &Location{URI(source), LSPRange(declaration)}
				} else if !entry.Shorthand {
					if field, _ := d.localFieldAt(position); field != nil {
						target = &Location{d.URI, field.declaration}
					}
				}
				return false
			}
		}
		return true
	}, nil)
	return hover, target
}
