package formatting

import (
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

const importWidth = 80

func namedImport(decl *syntax.Import, source []uint16, tokens []lexer.Token, first int) (string, int, bool) {
	span := decl.From.Location()
	last := first
	for last+1 < len(tokens) && tokens[last+1].Range.Start.Offset < span.End.Offset {
		last++
		if len(tokens[last].Comments()) > 0 {
			return "", first, false
		}
	}
	var prefix strings.Builder
	prefix.WriteString("import ")
	if decl.TypeOnly {
		prefix.WriteString("type ")
	}
	if decl.DefaultImport != nil {
		prefix.WriteString(decl.DefaultImport.Name + ", ")
	}
	items := make([]string, len(decl.Specifiers))
	for i, specifier := range decl.Specifiers {
		item := specifier.Imported.Name
		if specifier.Local != nil {
			item += " as " + specifier.Local.Name
		}
		if specifier.TypeOnly && !decl.TypeOnly {
			item = "type " + item
		}
		items[i] = item
	}
	from := " from " + lexer.Text(source[span.Start.Offset:span.End.Offset]).String()
	line := prefix.String() + "{ " + strings.Join(items, ", ") + " }" + from
	width := len(utf16.Encode([]rune(line)))
	if last+1 < len(tokens) && tokens[last+1].Kind == lexer.Symbol && tokens[last+1].Value.String() == ";" {
		width++
	}
	if width <= importWidth {
		return line, last, true
	}
	return prefix.String() + "{\n  " + strings.Join(items, ",\n  ") + ",\n}" + from, last, true
}
