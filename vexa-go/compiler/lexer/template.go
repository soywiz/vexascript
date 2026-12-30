package lexer

func syntheticSymbol(value string, at Position) Token {
	return Token{Kind: Symbol, Value: ascii(value), Range: Range{at, at}}
}

// Template contents become concatenations with synthetic punctuation, which
// preserves the source ranges used by the parser, diagnostics and editor.
func (l *lexer) template(previous *Token) []Token {
	allowShorthand := !l.options.TypeScript && allowsRegExp(previous)
	start := l.pos
	l.read()
	literalStart := l.pos
	// Raw tag segments split only at braced interpolations, even if a type
	// argument list hides the tag from the lexer.
	rawStart := l.pos.Offset
	var fragments []Token
	var value Text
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
			if len(fragments) == 0 && len(value) == 0 {
				fragments = []Token{l.fragment(start, String, nil)}
			} else {
				pushPlus(charStart)
				fragments = append(fragments, Token{Kind: String, Value: value, Range: Range{literalStart, charStart}})
			}
			template.End = l.pos
			fragments[0].Template = template
			return fragments
		case '\\':
			value = l.appendEscape(value, start, true)
		case '$':
			braced := l.peek() == '{'
			if !braced && (!allowShorthand || !identifierStart(l.identifierCode())) {
				value = append(value, '$')
				continue
			}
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
				l.readName(false)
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
	depth := 1
	var comments []Comment
	for l.peek() != eof {
		if l.skipTrivia(&comments, false) {
			continue
		}

		previous := &fragments[len(fragments)-1]
		switch l.peek() {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				l.read()
				return fragments
			}
		case '`':
			nested := l.template(previous)
			nested[0].setLeadingComments(comments)
			fragments = append(fragments, nested...)
			comments = nil
			continue
		}
		token := l.codeToken(previous)
		token.setLeadingComments(comments)
		fragments = append(fragments, token)
		comments = nil
	}
	l.fail(templateStart, "Unterminated template interpolation")
	return nil
}
