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
	return r.identifierCodeAt(r.pos.Offset)
}

func (r *reader) identifierCodeAt(offset int) int {
	c := r.at(offset)
	if c >= 0xd800 && c <= 0xdbff {
		return int(utf16.DecodeRune(rune(c), rune(r.at(offset+1))))
	}
	return c
}

func (r *reader) readName(jsx bool) {
	for {
		c := r.identifierCode()
		if !IsIdentifierPart(c) && !(jsx && c == '-') {
			return
		}
		r.read()
		if c > 0xffff {
			r.read()
		}
	}
}

func (r *reader) comment(shebang, lookahead bool) (Comment, bool) {
	start := r.pos
	kind := 0
	switch {
	case shebang && r.pos.Offset == 0 && r.peek() == '#' && r.next() == '!',
		r.peek() == '/' && r.next() == '/':
		r.readWhile(func(c int) bool { return c != '\n' && c != eof })
	case r.peek() == '/' && r.next() == '*':
		kind = 1
		r.read()
		r.read()
		for r.peek() != eof && !(r.peek() == '*' && r.next() == '/') {
			r.read()
		}
		if r.peek() == eof {
			if lookahead {
				// In JSX text this may be a literal slash and star.
				return Comment{}, false
			}
			r.fail(start, "Unterminated block comment")
		}
		r.read()
		r.read()
	default:
		return Comment{}, false
	}
	return Comment{kind, r.span(start), Range{start, r.pos}}, true
}

func (r *reader) skipTrivia(pending *[]Comment, shebang bool) bool {
	if whitespace(r.peek()) {
		r.readWhile(whitespace)
		return true
	}
	if comment, ok := r.comment(shebang, false); ok {
		*pending = append(*pending, comment)
		return true
	}
	return false
}
