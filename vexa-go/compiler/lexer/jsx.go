package lexer

import "slices"

// Generic arrows and interface call signatures can resemble opening tags.
func (l *lexer) startsGenericSignature(previous *Token) bool {
	probe := l.reader
	skipTrivia := func() {
		for {
			probe.readWhile(whitespace)
			if _, ok := probe.comment(false, true); !ok {
				return
			}
		}
	}
	skipGroup := func(open, close int) bool {
		if probe.read() != open {
			return false
		}
		depth := 1
		for probe.peek() != eof {
			skipTrivia()
			ch := probe.read()
			if ch == '\'' || ch == '"' || ch == '`' {
				for probe.peek() != eof {
					value := probe.read()
					if value == ch {
						break
					}
					if value == '\\' {
						probe.read()
					}
				}
				continue
			}
			if ch == open {
				depth++
			}
			if ch == close && !(close == '>' && probe.at(probe.pos.Offset-2) == '=') {
				depth--
				if depth == 0 {
					skipTrivia()
					return true
				}
			}
		}
		return false
	}
	if !skipGroup('<', '>') || !skipGroup('(', ')') {
		return false
	}
	hasReturnType := probe.peek() == ':'
	member := false
	if hasReturnType && previous != nil {
		switch previous.Value.String() {
		case "{", ";", ",":
			member = true
		}
	}
	for probe.peek() != eof {
		ch := probe.read()
		if member && (ch == ';' || ch == '}') {
			return true
		}
		if (ch == '=' || ch == '-') && probe.peek() == '>' {
			return true
		}
		if !hasReturnType || ch == '<' && probe.peek() == '/' {
			return false
		}
	}
	return false
}

// A leading slash can also start a regular expression such as /if/.
func (l *lexer) jsxBlockEnd() bool {
	probe := l.reader
	probe.read()
	if !identifierStart(probe.identifierCode()) {
		return false
	}
	probe.readName(false)
	probe.readWhile(whitespace)
	return probe.peek() == '}'
}

func (l *lexer) punctuation() {
	start := l.pos
	l.read()
	l.push(l.fragment(start, Symbol, l.span(start)))
}

func (l *lexer) jsxName() string {
	start := l.pos
	if !identifierStart(l.identifierCode()) {
		l.fail(start, "Expected JSX tag name")
	}
	l.readName(true)
	value := l.span(start)
	l.push(l.fragment(start, Identifier, value))
	return value.String()
}

func (l *lexer) jsxTag() string {
	tag := l.jsxName()
	for l.peek() == '.' {
		l.punctuation()
		tag += "." + l.jsxName()
	}
	return tag
}

func (l *lexer) jsxExpectEnd(message string) {
	if l.peek() != '>' {
		l.fail(l.pos, message)
	}
	l.punctuation()
}

func (l *lexer) jsxElement() {
	l.punctuation() // <
	tag := ""
	if l.peek() != '>' {
		tag = l.jsxTag()
		l.jsxAttributes()
	}
	if l.peek() == '/' {
		l.punctuation()
		l.jsxExpectEnd("Expected '>' to close self-closing JSX element")
		return
	}
	l.jsxExpectEnd("Expected '>' in JSX opening tag")
	l.openTags = append(l.openTags, tag)
	l.jsxChildren()
	l.openTags = l.openTags[:len(l.openTags)-1]
}

func (l *lexer) jsxAttributes() {
	for {
		l.readWhile(whitespace)
		switch l.peek() {
		case eof:
			l.fail(l.pos, "Unterminated JSX opening tag")
		case '>', '/':
			return
		case '{':
			l.jsxExpression()
			continue
		}
		if !identifierStart(l.identifierCode()) {
			l.fail(l.pos, "Unexpected character in JSX opening tag")
		}
		l.jsxName()
		l.readWhile(whitespace)
		if l.peek() != '=' {
			continue
		}
		l.punctuation()
		l.readWhile(whitespace)
		switch l.peek() {
		case '"', '\'':
			l.push(l.quoted(l.pos, String))
		case '{':
			l.jsxExpression()
		default:
			l.fail(l.pos, "Expected JSX attribute value")
		}
	}
}

func (l *lexer) jsxExpression() {
	start := l.pos
	l.punctuation() // {
	depth, first := 1, true
	for l.peek() != eof {
		if l.skipTrivia(&l.pending, false) {
			continue
		}
		switch {
		case l.peek() == '{':
			l.punctuation()
			depth++
		case l.peek() == '}':
			l.punctuation()
			depth--
			if depth == 0 {
				return
			}
			continue
		case first && l.peek() == '/' && l.jsxBlockEnd():
			// JSX block closing markers such as {/if} use a punctuation slash.
			l.punctuation()
		default:
			l.readCodeToken()
		}
		first = false
	}
	l.fail(start, "Unterminated JSX expression container")
}

func (l *lexer) peekClosingTag() (string, bool) {
	probe := l.reader
	probe.read()
	probe.read()
	probe.readWhile(whitespace)
	if probe.peek() == '>' {
		return "", true
	}
	start := probe.pos
	for identifierStart(probe.identifierCode()) {
		probe.readName(true)
		if probe.peek() != '.' {
			tag := probe.span(start)
			probe.readWhile(whitespace)
			return tag.String(), probe.peek() == '>'
		}
		probe.read()
	}
	return "", false
}

func (l *lexer) jsxChildren() {
	for {
		start := l.pos
		l.readWhile(func(c int) bool { return c != '<' && c != '{' && c != eof })
		if l.pos != start {
			l.push(l.fragment(start, JSXText, l.span(start)))
		}
		switch {
		case l.peek() == eof:
			l.fail(start, "Unterminated JSX element")
		case l.peek() == '{':
			l.jsxExpression()
		case l.next() == '/':
			tag, ok := l.peekClosingTag()
			last := len(l.openTags) - 1
			if ok && tag != l.openTags[last] && slices.Contains(l.openTags[:last], tag) {
				// Leave an ancestor's closing tag for that element to consume.
				return
			}
			l.punctuation() // <
			l.punctuation() // /
			l.readWhile(whitespace)
			if l.peek() != '>' {
				l.jsxTag()
				l.readWhile(whitespace)
			}
			l.jsxExpectEnd("Expected '>' to close JSX closing tag")
			return
		default:
			l.jsxElement()
		}
	}
}
