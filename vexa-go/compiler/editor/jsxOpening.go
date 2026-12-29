package editor

import (
	"regexp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var openingTagPrefix = regexp.MustCompile(`<([A-Za-z_][A-Za-z0-9_.-]*)?$`)
var unfinishedOpeningTag = regexp.MustCompile(`<([A-Za-z_][A-Za-z0-9_.-]*)?\s*$`)

func (w Workspace) jsxOpeningTagCompletions(document *Document, position Position) []CompletionItem {
	line := byteOffset(document.Source, Position{Line: position.Line})
	offset := byteOffset(document.Source, position)
	if offset < line {
		return nil
	}
	match := openingTagPrefix.FindStringSubmatch(document.Source[line:offset])
	if match == nil {
		return nil
	}
	if document.Analysis == nil {
		document = w.recoverJSXOpeningTag(document)
		if document.Analysis == nil {
			return nil
		}
	}
	prefix := strings.ToLower(match[1])
	editRange := Range{Start: Position{position.Line, position.Character - len(prefix)}, End: position}
	items := make([]CompletionItem, 0)
	seen := make(map[string]bool)
	for _, item := range document.Analysis.JSXIntrinsicElements() {
		if !seen[item.Name] && strings.HasPrefix(strings.ToLower(item.Name), prefix) {
			seen[item.Name] = true
			items = append(items, CompletionItem{Label: item.Name, Kind: 12, SortText: "0-" + item.Name,
				Detail: "Intrinsic JSX element: " + item.Type, TextEdit: &Edit{Range: editRange, NewText: item.Name}})
		}
	}
	offset = byteOffset(document.Source, position)
	for _, symbol := range document.lexicalCompletions(offset) {
		name := symbol.Label
		if seen[name] || name == "" {
			continue
		}
		seen[name] = true
		if symbol.Kind == 3 && name[0] >= 'A' && name[0] <= 'Z' && strings.HasPrefix(strings.ToLower(name), prefix) {
			items = append(items, CompletionItem{Label: name, Kind: 3, Detail: symbol.Detail, SortText: "1-" + name,
				TextEdit: &Edit{Range: editRange, NewText: name}})
		}
	}
	return items
}

func (w Workspace) recoverJSXOpeningTag(document *Document) *Document {
	lines := strings.Split(document.Source, "\n")
	for i, line := range lines {
		if match := unfinishedOpeningTag.FindStringSubmatchIndex(line); match != nil {
			name := "div"
			if match[2] >= 0 {
				name = line[match[2]:match[3]]
			}
			lines[i] = line[:match[0]] + "<" + name + " />"
		}
	}
	recovered := strings.Join(lines, "\n")
	openProgram := func(path string) (*syntax.Program, bool) {
		if w.OpenDocument != nil {
			if open := w.OpenDocument(URI(path)); open != nil {
				return open.Program, open.Program != nil
			}
		}
		return nil, false
	}
	adjusted := OpenWithImports(document.URI, recovered, openProgram)
	if adjusted.Analysis == nil {
		if suffix := remainingSourceDelimiters(recovered, document.lexerOptions()); suffix != "" {
			adjusted = OpenWithImports(document.URI, recovered+"\n"+suffix, openProgram)
		}
	}
	return adjusted
}

func remainingSourceDelimiters(source string, options lexer.Options) string {
	tokens, err := lexer.Tokenize(source, options)
	if err != nil {
		return ""
	}
	var closers []byte
	for _, token := range tokens {
		if token.Kind != lexer.Symbol {
			continue
		}
		switch token.Value.String() {
		case "(":
			closers = append(closers, ')')
		case "[":
			closers = append(closers, ']')
		case "{":
			closers = append(closers, '}')
		case ")", "]", "}":
			if len(closers) == 0 || closers[len(closers)-1] != token.Value.String()[0] {
				return ""
			}
			closers = closers[:len(closers)-1]
		}
	}
	slices.Reverse(closers)
	return string(closers)
}
