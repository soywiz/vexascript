package editor

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/soywiz/vexascript"
)

var jsxCompletionPrefixes = []struct {
	kind   string
	regexp *regexp.Regexp
}{
	{"open", regexp.MustCompile(`\{#([A-Za-z]*)$`)},
	{"branch", regexp.MustCompile(`\{:\s*([A-Za-z]*(?:\s+[A-Za-z]*)?)$`)},
	{"close", regexp.MustCompile(`\{/([A-Za-z]*)$`)},
}

var jsxBlockCompletions = sync.OnceValue(func() map[string][]CompletionItem {
	var candidates map[string][]CompletionItem
	if err := json.Unmarshal(vexascript.JSXBlockCompletions, &candidates); err != nil {
		panic(err)
	}
	return candidates
})

var closingTagPrefix = regexp.MustCompile(`</([A-Za-z_][A-Za-z0-9_.:-]*)?$`)
var jsxOpeningTagName = regexp.MustCompile(`^<([A-Za-z_][A-Za-z0-9_.:-]*)(?:\s|/?>)`)
var jsxClosingTag = regexp.MustCompile(`^</([A-Za-z_][A-Za-z0-9_.:-]*)\s*>$`)
var jsxSelfClosingTag = regexp.MustCompile(`/\s*>$`)

func (d *Document) jsxCompletions(position Position) []CompletionItem {
	offset := byteOffset(d.Source, position)
	line := byteOffset(d.Source, Position{Line: position.Line})
	if offset < line {
		return nil
	}
	before := d.Source[line:offset]
	for _, candidate := range jsxCompletionPrefixes {
		match := candidate.regexp.FindStringSubmatchIndex(before)
		if match == nil {
			continue
		}
		prefix := strings.ToLower(strings.Join(strings.Fields(before[match[2]:match[3]]), " "))
		start := Position{position.Line, len(utf16.Encode([]rune(before[:match[0]+2])))}
		end := position
		if offset < len(d.Source) && d.Source[offset] == '}' {
			end.Character++
		}
		items := make([]CompletionItem, 0)
		for _, item := range jsxBlockCompletions()[candidate.kind] {
			if strings.HasPrefix(item.FilterText, prefix) {
				item.Kind = 15
				item.InsertTextFormat = 2
				item.SortText = fmt.Sprintf("0-jsx-block-%02d", len(items))
				item.TextEdit = &Edit{Range: Range{start, end}, NewText: item.InsertText}
				item.InsertText = ""
				items = append(items, item)
			}
		}
		return items
	}
	if match := closingTagPrefix.FindStringSubmatch(before); match != nil {
		return closingTagItems(d.Source[:offset], position, match[1])
	}
	return nil
}

func closingTagItems(source string, position Position, prefix string) []CompletionItem {
	replace := Range{Position{position.Line, position.Character - len(prefix)}, position}
	seen := make(map[string]bool)
	items := make([]CompletionItem, 0)
	for _, name := range slices.Backward(pendingJSXTags(source)) {
		if !seen[name] && strings.HasPrefix(strings.ToLower(name), strings.ToLower(prefix)) {
			seen[name] = true
			items = append(items, CompletionItem{
				Label: name, Kind: 12, Detail: "Closing JSX element", SortText: "0-" + name,
				TextEdit: &Edit{Range: replace, NewText: name + ">"},
			})
		}
	}
	return items
}

func pendingJSXTags(source string) []string {
	var stack []string
	for {
		start := strings.IndexByte(source, '<')
		if start < 0 {
			break
		}
		source = source[start:]
		end := jsxTagEnd(source)
		if end < 0 {
			break
		}
		tag := source[:end+1]
		source = source[end+1:]
		if close := jsxClosingTag.FindStringSubmatch(tag); close != nil {
			for index, name := range slices.Backward(stack) {
				if name == close[1] {
					stack = slices.Delete(stack, index, index+1)
					break
				}
			}
		} else if open := jsxOpeningTagName.FindStringSubmatch(tag); open != nil && !jsxSelfClosingTag.MatchString(tag) {
			stack = append(stack, open[1])
		}
	}
	return stack
}

func jsxTagEnd(source string) int {
	var quote byte
	braces := 0
	for offset := 1; offset < len(source); offset++ {
		character := source[offset]
		if quote != 0 {
			if character == '\\' {
				offset++
			} else if character == quote {
				quote = 0
			}
			continue
		}
		switch character {
		case '\'', '"':
			quote = character
		case '{':
			braces++
		case '}':
			braces = max(0, braces-1)
		case '>':
			if braces == 0 {
				return offset
			}
		}
	}
	return -1
}
