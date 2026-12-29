package editor

import (
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

func completionPrefixStart(source string, offset int) int {
	for offset > 0 {
		r, size := utf8.DecodeLastRuneInString(source[:offset])
		if !lexer.IsIdentifierPart(int(r)) {
			break
		}
		offset -= size
	}
	if offset > 1 && source[offset-1] == '#' && source[offset-2] == '.' {
		offset--
	}
	return offset
}

func completionPrefixEnd(source string, offset int) int {
	if offset > 0 && offset < len(source) && source[offset-1] == '.' && source[offset] == '#' {
		offset++
	}
	for offset < len(source) {
		r, size := utf8.DecodeRuneInString(source[offset:])
		if !lexer.IsIdentifierPart(int(r)) {
			break
		}
		offset += size
	}
	return offset
}

func identifierColumns(text string) int {
	n := 0
	for _, r := range text {
		n += utf16.RuneLen(r)
	}
	return n
}

func needsIdentifierEdit(label string) bool {
	label, special := strings.CutPrefix(label, "#")
	for _, r := range label {
		if !lexer.IsIdentifierPart(int(r)) {
			return false
		}
		special = special || r == '$' || r >= utf8.RuneSelf
	}
	return special
}
