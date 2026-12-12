package lexer

// Template contents become concatenations with synthetic punctuation, which
// preserves the source ranges used by the parser, diagnostics and editor.
func (l *lexer) template() []Token {
	start := l.pos
	l.read()
	literalStart := l.pos
	var fragments []Token
	var value Text
	hadInterpolation := false

	pushPlus := func(at Position) {
		if len(fragments) > 0 {
			fragments = append(fragments, syntheticSymbol("+", at))
		}
	}

	for l.peek() != eof {
		charStart := l.pos
		switch char := l.read(); char {
		case '`':
			if !hadInterpolation && len(value) == 0 {
				return []Token{l.fragment(start, String, nil)}
			}
			pushPlus(charStart)
			return append(fragments, Token{Kind: String, Value: value, Range: Range{literalStart, charStart}})
		case '\\':
			value = append(value, l.escape(start, true))
		case '$':
			braced := l.peek() == '{'
			if !braced && (l.options.TypeScript || !identifierStart(l.peek())) {
				value = append(value, '$')
				continue
			}
			hadInterpolation = true
			if len(value) > 0 || len(fragments) == 0 {
				pushPlus(charStart)
				fragments = append(fragments, Token{Kind: String, Value: value, Range: Range{literalStart, charStart}})
			}
			value = nil
			if braced {
				open := l.pos
				l.read()
				pushPlus(open)
				fragments = l.templateExpression(append(fragments, syntheticSymbol("(", open)), start)
			} else {
				identifierStart := l.pos
				l.readWhile(identifierPart)
				pushPlus(charStart)
				fragments = append(fragments,
					syntheticSymbol("(", charStart),
					l.fragment(identifierStart, Identifier, l.span(identifierStart)),
				)
			}
			fragments = append(fragments, syntheticSymbol(")", l.pos))
			literalStart = l.pos
		default:
			value = append(value, uint16(char))
		}
	}
	l.fail(start, "Unterminated template literal")
	return nil
}

func (l *lexer) templateExpression(fragments []Token, templateStart Position) []Token {
	previous := fragments[len(fragments)-1]
	depth := 1
	var comments []Comment
	for l.peek() != eof {
		if whitespace(l.peek()) {
			l.readWhile(whitespace)
			continue
		}
		if comment, ok := l.comment(false); ok {
			comments = append(comments, comment)
			continue
		}

		start := l.pos
		switch l.peek() {
		case '{', '}':
			char := l.read()
			if char == '{' {
				depth++
			} else {
				depth--
				if depth == 0 {
					return fragments
				}
			}
			token := l.fragment(start, Symbol, l.span(start))
			token.LeadingComments = comments
			fragments = append(fragments, token)
		case '`':
			for _, token := range l.template() {
				if len(comments) > 0 {
					token.LeadingComments = comments
					comments = nil
				}
				fragments = append(fragments, token)
				previous = token
			}
		default:
			token := l.codeToken(&previous, true)
			token.LeadingComments = comments
			fragments = append(fragments, token)
			previous = token
		}
		comments = nil
	}
	l.fail(templateStart, "Unterminated template interpolation")
	return nil
}
