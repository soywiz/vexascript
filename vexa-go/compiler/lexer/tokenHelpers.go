package lexer

import (
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

func whitespace(c int) bool { return c == ' ' || c == '\t' || c == '\r' || c == '\n' }
func digit(c int) bool      { return c >= '0' && c <= '9' }
func identifierStart(c int) bool {
	if c < utf8.RuneSelf {
		return c == '$' || c == '_' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
	}
	ch := rune(c)
	return (unicode.IsLetter(ch) || unicode.Is(unicode.Nl, ch) || unicode.Is(unicode.Other_ID_Start, ch)) &&
		!unicode.Is(unicode.Pattern_Syntax, ch)
}

// IsIdentifierPart reports whether a code point may continue a VexaScript identifier.
func IsIdentifierPart(c int) bool {
	return identifierStart(c) || digit(c) || c >= utf8.RuneSelf &&
		(c == 0x200c || c == 0x200d || unicode.In(rune(c), unicode.Mn, unicode.Mc, unicode.Nd, unicode.Pc, unicode.Other_ID_Continue))
}

// Classify a complete code point while retaining UTF-16 offsets for the LSP.
func (r *reader) identifierCode() int {
	c := r.peek()
	if c >= 0xd800 && c <= 0xdbff {
		return int(utf16.DecodeRune(rune(c), rune(r.next())))
	}
	return c
}
