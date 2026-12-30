// Package lexer implements VexaScript tokenization and UTF-16 source ranges.
package lexer

import "unicode/utf16"

type Options struct {
	JSX        bool
	TypeScript bool
}

type reader struct {
	source Text
	pos    Position
}

const eof = -1

func (r *reader) at(offset int) int {
	if offset < len(r.source) {
		return int(r.source[offset])
	}
	return eof
}

func (r *reader) peek() int { return r.at(r.pos.Offset) }
func (r *reader) next() int { return r.at(r.pos.Offset + 1) }

func (r *reader) read() int {
	c := r.peek()
	if c != eof {
		r.pos.Offset++
		r.pos.Column++
		if c == '\n' {
			r.pos.Line++
			r.pos.Column = 0
		}
	}
	return c
}

func (r *reader) readWhile(predicate func(int) bool) {
	for predicate(r.peek()) {
		r.read()
	}
}

func (r *reader) span(start Position) Text {
	return r.source[start.Offset:r.pos.Offset]
}

type lexer struct {
	reader
	options  Options
	tokens   *TokenBuffer
	pending  []Comment
	openTags []string
}

func Tokenize(source string, options Options) ([]Token, error) {
	tokens, err := tokenizeBuffer(source, options, false)
	if err != nil {
		return nil, err
	}
	return tokens.Slice(0, tokens.Len()), nil
}

// TokenizeBuffer keeps source positions compact for parser lookups.
func TokenizeBuffer(source string, options Options) (*TokenBuffer, error) {
	return tokenizeBuffer(source, options, true)
}

func tokenizeBuffer(source string, options Options, compact bool) (tokens *TokenBuffer, err error) {
	// All errors terminate the scan. Catch only documented lexical errors.
	defer func() {
		if failure := recover(); failure != nil {
			if lexError, ok := failure.(*Error); ok {
				err = lexError
			} else {
				panic(failure)
			}
		}
	}()
	// Each UTF-8 rune occupies at least as many bytes as UTF-16 code units.
	// Encode directly into the reader's buffer to avoid a temporary rune slice.
	units := make(Text, 0, len(source))
	for _, char := range source {
		if char <= 0xffff {
			units = append(units, uint16(char))
		} else {
			first, second := utf16.EncodeRune(char)
			units = append(units, uint16(first), uint16(second))
		}
	}
	// Use a bounded estimate to limit growth copies without reserving a large
	// token buffer for a source file that consists mostly of trivia.
	capacity := min(len(units)/5+1, 16_384)
	packedPositions := compact && uint64(len(units)) <= uint64(^uint32(0))
	l := lexer{reader: reader{source: units}, options: options, tokens: newTokenBuffer(capacity, packedPositions)}
	for l.peek() != eof {
		if l.skipTrivia(&l.pending, true) {
			continue
		}
		l.readCodeToken()
	}
	l.push(l.fragment(l.pos, EndOfFile, ascii("<eof>")))
	return l.tokens, nil
}

func (l *lexer) readCodeToken() {
	code := l.peek()
	var previous *Token
	if code == '/' || code == '%' || code == '`' || (code == '<' && l.options.JSX) {
		token := l.tokens.previous()
		previous = &token
	}
	switch {
	case l.options.JSX && code == '<' && allowsRegExp(previous) && (l.next() == '>' || identifierStart(l.identifierCodeAt(l.pos.Offset+1)) && !l.startsGenericSignature(previous)):
		l.jsxElement()
	case code == '\x60':
		for _, token := range l.template(previous) {
			l.push(token)
		}
	default:
		l.push(l.codeToken(previous))
	}
}
