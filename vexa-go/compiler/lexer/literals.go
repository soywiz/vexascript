package lexer

import (
	"encoding/json"
	"slices"
	"unicode/utf16"

	"github.com/soywiz/vexascript"
)

// Longest operators precede their prefixes in the shared lexer vocabulary.
type tokenVocabulary struct {
	Operators, ExpressionKeywords, ExpressionSymbols []string
}

var vocabulary = func() tokenVocabulary {
	var words tokenVocabulary
	if err := json.Unmarshal(vexascript.LexerTokens, &words); err != nil {
		panic(err)
	}
	return words
}()

func hexValue(c int) int {
	switch {
	case digit(c):
		return c - '0'
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	default:
		return -1
	}
}

func (r *reader) digits(start Position, valid func(int) bool, message string, seen, required bool) {
	separator := false
	for {
		c := r.peek()
		if valid(c) {
			seen = true
			separator = false
		} else if c == '_' {
			if !seen || separator {
				r.fail(start, message)
			}
			separator = true
		} else {
			break
		}
		r.read()
	}
	if required && !seen || separator {
		r.fail(start, message)
	}
}

func numberSuffix(c int) bool {
	return c == 'n' || c == 'N' || c == 'L' || c == 'i'
}

func (r *reader) readNumber(start Position) Text {
	first := r.read()
	baseName := ""
	var valid func(int) bool
	if first == '0' {
		switch r.peek() {
		case 'x', 'X':
			baseName = "hex"
			valid = func(c int) bool { return hexValue(c) >= 0 }
		case 'b', 'B':
			baseName = "binary"
			valid = func(c int) bool { return c == '0' || c == '1' }
		case 'o', 'O':
			baseName = "octal"
			valid = func(c int) bool { return c >= '0' && c <= '7' }
		}
	}
	const invalid = "Invalid number literal"
	if valid != nil {
		r.read()
		message := "Invalid " + baseName + " number literal"
		r.digits(start, valid, message, false, true)
		if IsIdentifierPart(r.identifierCode()) && !numberSuffix(r.peek()) {
			r.fail(start, message)
		}
	} else {
		r.digits(start, digit, invalid, first != '.', first == '.')
	}

	if r.peek() == '.' {
		next := r.next()
		if digit(next) {
			r.read()
			r.digits(start, digit, invalid, false, true)
		} else if !identifierStart(r.identifierCodeAt(r.pos.Offset+1)) && next != '.' {
			r.read()
		}
	}
	if r.peek() == 'e' || r.peek() == 'E' {
		r.read()
		if r.peek() == '+' || r.peek() == '-' {
			r.read()
		}
		r.digits(start, digit, "Invalid exponent in number literal", false, true)
	}
	if numberSuffix(r.peek()) {
		r.read()
	}
	return r.span(start)
}

func (r *reader) appendEscape(value Text, start Position, template bool) Text {
	code := r.readEscape(start, template)
	// Preserve individual UTF-16 code units, including escaped surrogates.
	if code <= 0xffff {
		return append(value, uint16(code))
	}
	return utf16.AppendRune(value, rune(code))
}

func (r *reader) readEscape(start Position, template bool) int {
	context := "string literal"
	if template {
		context = "template literal"
	}
	if r.peek() == eof {
		r.fail(start, "Unterminated escape sequence in "+context)
	}
	escapeStart := r.pos
	escaped := r.read()
	switch escaped {
	case 'n':
		return '\n'
	case 'r':
		return '\r'
	case 't':
		return '\t'
	case 'b':
		return '\b'
	case 'f':
		return '\f'
	case 'v':
		return '\v'
	case '0':
		return 0
	case 'x':
		return r.hexEscape(start, 2, "Invalid hex escape sequence in "+context)
	case 'u':
		message := "Invalid unicode escape sequence in " + context
		if r.peek() != '{' {
			return r.hexEscape(start, 4, message)
		}
		r.read()
		code := 0
		for {
			code = code*16 + r.hexEscape(start, 1, message)
			if code > 0x10ffff {
				r.fail(start, message)
			}
			if r.peek() == '}' {
				r.read()
				return code
			}
		}
	}
	if escaped >= 33 && escaped <= 126 || identifierStart(escaped) {
		return escaped
	}
	if template {
		start = escapeStart
	}
	r.fail(start, "Unsupported escape sequence \\"+string(rune(escaped))+" in "+context)
	return 0
}

func (r *reader) hexEscape(start Position, width int, message string) int {
	var value int
	for range width {
		digit := hexValue(r.read())
		if digit < 0 {
			r.fail(start, message)
		}
		value = value<<4 | digit
	}
	return value
}

func (r *reader) quoted(start Position, kind Kind) Token {
	quote := r.read()
	segment := r.pos.Offset
	var value Text
	for r.peek() != eof {
		c := r.read()
		if c == quote {
			span := r.source[segment : r.pos.Offset-1]
			if value == nil {
				value = span
			} else {
				value = append(value, span...)
			}
			token := r.fragment(start, kind, value)
			token.StringQuote = DoubleQuote
			if quote == '\'' {
				token.StringQuote = SingleQuote
			}
			return token
		}
		if c == '\\' {
			value = append(value, r.source[segment:r.pos.Offset-1]...)
			value = r.appendEscape(value, start, false)
			segment = r.pos.Offset
		}
	}
	r.fail(start, "Unterminated string literal")
	return Token{}
}

func allowsRegExp(previous *Token) bool {
	if previous == nil || previous.Kind == EndOfFile {
		return true
	}
	switch previous.Kind {
	case Identifier:
		return slices.Contains(vocabulary.ExpressionKeywords, previous.Value.String())
	case Symbol:
		return slices.Contains(vocabulary.ExpressionSymbols, previous.Value.String())
	}
	return false
}

// Both the match-arm lookahead and the actual scan stop on the same
// closing slash, line break or EOF. Only the actual scan reports errors.
func (r *reader) regexpEnd() int {
	escaped, inClass := false, false
	for index := r.pos.Offset + 1; index < len(r.source); index++ {
		c := r.source[index]
		if c == '\n' || c == '\r' {
			return index
		}
		switch {
		case escaped:
			escaped = false
		case c == '\\':
			escaped = true
		case c == '[':
			inClass = true
		case c == ']':
			inClass = false
		case c == '/' && !inClass:
			return index
		}
	}
	return len(r.source)
}

func (r *reader) looksLikeRegularExpressionMatchArm() bool {
	end := r.regexpEnd()
	if r.at(end) != '/' {
		return false
	}
	probe := *r
	probe.pos.Offset = end + 1
	probe.readName(false)
	probe.readWhile(whitespace)
	return matchesASCII(r.source[probe.pos.Offset:], "->")
}

func (r *reader) regexp(start Position) Text {
	end := r.regexpEnd()
	r.pos.Column += end - r.pos.Offset
	r.pos.Offset = end
	if r.read() != '/' {
		r.fail(start, "Unterminated regular expression literal")
	}
	r.readName(false)
	return r.span(start)
}

func (l *lexer) codeToken(previous *Token) Token {
	start := l.pos
	c, next := l.peek(), l.next()
	switch {
	case c == '/' && next != '/' && next != '*' &&
		(allowsRegExp(previous) || l.looksLikeRegularExpressionMatchArm()):
		return l.fragment(start, RegExp, l.regexp(start))
	case c == '"' || c == '\'':
		return l.quoted(start, String)
	case !l.options.TypeScript && c == '#' && (next == '"' || next == '\''):
		l.read()
		return l.quoted(start, Character)
	case identifierStart(l.identifierCode()):
		l.readName(false)
		return l.fragment(start, Identifier, l.span(start))
	case digit(c) || c == '.' && digit(next):
		return l.fragment(start, Number, l.readNumber(start))
	default:
		// A topic ends an operand, so the slash following it starts division.
		symbol := l.symbol()
		if c == '%' && len(symbol) == 1 && !l.options.TypeScript && allowsRegExp(previous) {
			return l.fragment(start, Topic, symbol)
		}
		return l.fragment(start, Symbol, symbol)
	}
}

func matchesASCII(text Text, word string) bool {
	if len(text) < len(word) {
		return false
	}
	for i := range word {
		if text[i] != uint16(word[i]) {
			return false
		}
	}
	return true
}

var operatorPrefixes = func() map[uint16][]string {
	prefixes := make(map[uint16][]string)
	for _, operator := range vocabulary.Operators {
		first := uint16(operator[0])
		prefixes[first] = append(prefixes[first], operator)
	}
	return prefixes
}()

func (r *reader) symbol() Text {
	start := r.pos
	next := r.source[r.pos.Offset:]
	words := operatorPrefixes[next[0]]
	if index := slices.IndexFunc(words, func(word string) bool { return matchesASCII(next, word) }); index >= 0 {
		for range len(words[index]) {
			r.read()
		}
	} else {
		r.read()
	}
	return r.span(start)
}
