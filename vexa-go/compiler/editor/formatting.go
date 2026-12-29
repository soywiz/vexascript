package editor

import (
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/formatting"
)

func (d *Document) Format() ([]Edit, error) {
	formatted, err := formatting.Format(d.Source)
	if err != nil {
		return nil, err
	}
	if formatted != "" {
		formatted += "\n"
	}
	line := strings.Count(d.Source, "\n")
	end := d.Source[strings.LastIndexByte(d.Source, '\n')+1:]
	column := len(utf16.Encode([]rune(end)))
	return []Edit{{Range: Range{End: Position{line, column}}, NewText: formatted}}, nil
}

// FormatRange makes a single edit and preserves the selected lines' base indentation.
func (d *Document) FormatRange(selection Range) ([]Edit, error) {
	if compare(selection.Start, selection.End) > 0 {
		selection.Start, selection.End = selection.End, selection.Start
	}
	start := byteOffset(d.Source, Position{max(0, selection.Start.Line), max(0, selection.Start.Character)})
	end := byteOffset(d.Source, Position{max(0, selection.End.Line), max(0, selection.End.Character)})
	selected := d.Source[start:end]
	lines := strings.Split(selected, "\n")
	indent := commonIndent(lines)
	for index, line := range lines {
		lines[index] = strings.TrimPrefix(line, indent)
	}
	formatted, err := formatting.Format(strings.Join(lines, "\n"))
	if err != nil {
		return nil, err
	}
	lines = strings.Split(formatted, "\n")
	for index, line := range lines {
		if line != "" {
			lines[index] = indent + line
		}
	}
	formatted = strings.Join(lines, "\n")
	if strings.HasSuffix(selected, "\n") {
		formatted += "\n"
	}
	return []Edit{{Range: selection, NewText: formatted}}, nil
}

func commonIndent(lines []string) string {
	var indent string
	found := false
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		length := len(line) - len(strings.TrimLeft(line, " \t"))
		if !found {
			indent, found = line[:length], true
			continue
		}
		length = min(length, len(indent))
		for length > 0 && !strings.HasPrefix(line, indent[:length]) {
			length--
		}
		indent = indent[:length]
	}
	return indent
}
