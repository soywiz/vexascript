package lexer

// Template contents become concatenations with synthetic punctuation, which
// preserves the source ranges used by the parser, diagnostics and editor.
func (l *lexer) template(previous *Token) []Token {
	allowShorthand := !l.options.TypeScript && (allowsRegExp(previous) || previous.Value.String() == "yield")
	start := l.pos
	l.read()
	literalStart := l.pos
	// Raw tag segments split only at braced interpolations, even if a type
	// argument list hides the tag from the lexer.
	rawStart := l.pos.Offset
	var fragments []Token
	var value Text
	hadInterpolation := false
	template := &Template{Start: start}

	pushPlus := func(at Position) {
		if len(fragments) > 0 {
			fragments = append(fragments, syntheticSymbol("+", at))
		}
	}

	for l.peek() != eof {
		charStart := l.pos
		switch char := l.read(); char {
		case '`':
			template.Parts = append(template.Parts, l.source[rawStart:charStart.Offset])
			if !hadInterpolation && len(value) == 0 {
				fragments = []Token{l.fragment(start, String, nil)}
			} else {
				pushPlus(charStart)
				fragments = append(fragments, Token{Kind: String, Value: value, Range: Range{literalStart, charStart}})
			}
			template.End = l.pos
			fragments[0].Template = template
			return fragments
		case '\\':
			value = append(value, l.escape(start, true))
		case '$':
			braced := l.peek() == '{'
			if !braced && (!allowShorthand || !identifierStart(l.peek())) {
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
				template.Parts = append(template.Parts, l.source[rawStart:charStart.Offset])
				open := l.pos
				template.ArgumentOffsets = append(template.ArgumentOffsets, open.Offset)
				l.read()
				pushPlus(open)
				fragments = l.templateExpression(append(fragments, syntheticSymbol("(", open)), start)
				rawStart = l.pos.Offset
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
		if comment, ok := l.comment(false, false); ok {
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
			token.setLeadingComments(comments)
			fragments = append(fragments, token)
		case '`':
			for _, token := range l.template(&previous) {
				if len(comments) > 0 {
					token.setLeadingComments(comments)
					comments = nil
				}
				fragments = append(fragments, token)
				previous = token
			}
		default:
			token := l.codeToken(&previous, true)
			token.setLeadingComments(comments)
			fragments = append(fragments, token)
			previous = token
		}
		comments = nil
	}
	l.fail(templateStart, "Unterminated template interpolation")
	return nil
}
