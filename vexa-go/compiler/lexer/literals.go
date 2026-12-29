package lexer

import "unicode/utf16"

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

func (r *reader) number(start Position) Text {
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
		if IsIdentifierPart(r.peek()) && !numberSuffix(r.peek()) {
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
		} else if !identifierStart(next) && next != '.' {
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
	code := r.escape(start, template)
	// Preserve individual UTF-16 code units, including escaped surrogates.
	if code <= 0xffff {
		return append(value, uint16(code))
	}
	return utf16.AppendRune(value, rune(code))
}

func (r *reader) escape(start Position, template bool) int {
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
	if escaped >= 33 && escaped <= 126 {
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
		switch previous.Value.String() {
		case "return", "throw", "case", "delete", "void", "typeof", "await", "yield",
			"in", "instanceof", "is", "new", "default", "else", "do", "when":
			return true
		}
	case Symbol:
		switch previous.Value.String() {
		case "(", "{", "[", ",", ";", ":", "=", "+=", "-=", "*=", "**=", "/=", "%=", "<<=", ">>=", ">>>=",
			"&=", "|=", "^=", "&&=", "||=", "??=", "?", "=>", "->", "|>", "||", "&&", "??", "|", "^", "&",
			"==", "!=", "===", "!==", "<", ">", "<=", ">=", "<=>", "+", "-", "*", "/", "\\", "%", "**", "!", "~", "...":
			return true
		}
	}
	return false
}

func (r *reader) regexpMatchArm() bool {
	escaped, inClass := false, false
	for index := r.pos.Offset + 1; index < len(r.source); index++ {
		c := r.source[index]
		if c == '\n' || c == '\r' {
			return false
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
			index++
			for IsIdentifierPart(r.at(index)) {
				index++
			}
			for whitespace(r.at(index)) {
				index++
			}
			return matchesASCII(r.source[index:], "->")
		}
	}
	return false
}

func (r *reader) regexp(start Position) Text {
	r.read()
	escaped, inClass := false, false
	for r.peek() != eof {
		c := r.read()
		if c == '\n' || c == '\r' {
			break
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
			if r.pos.Offset == start.Offset+2 {
				r.fail(start, "Empty regular expression literal")
			}
			r.readWhile(IsIdentifierPart)
			return r.span(start)
		}
	}
	r.fail(start, "Unterminated regular expression literal")
	return nil
}

func (l *lexer) codeToken(previous *Token, interpolation bool) Token {
	start := l.pos
	c, next := l.peek(), l.next()
	switch {
	case c == '/' && next != '/' && next != '*' &&
		(!interpolation || next != '=' && next != eof) &&
		(allowsRegExp(previous) || !interpolation && l.regexpMatchArm()):
		return l.fragment(start, RegExp, l.regexp(start))
	case c == '"' || c == '\'':
		return l.quoted(start, String)
	case !l.options.TypeScript && c == '#' && (next == '"' || next == '\''):
		l.read()
		return l.quoted(start, Character)
	case identifierStart(l.identifierCode()):
		l.readIdentifier()
		return l.fragment(start, Identifier, l.span(start))
	case digit(c) || c == '.' && digit(next):
		return l.fragment(start, Number, l.number(start))
	default:
		// A topic ends an operand, so the slash following it starts division.
		symbol := l.symbol()
		if c == '%' && len(symbol) == 1 && !l.options.TypeScript && allowsRegExp(previous) {
			return l.fragment(start, Topic, symbol)
		}
		return l.fragment(start, Symbol, symbol)
	}
}
