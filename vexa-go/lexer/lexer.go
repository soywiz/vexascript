// Package lexer implements VexaScript tokenization and UTF-16 source ranges.
package lexer

import (
	"slices"
	"strconv"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

type Kind uint8

const (
	Identifier Kind = iota
	Number
	String
	Character
	RegExp
	Symbol
	JSXText
	EndOfFile
)

type Position struct {
	Offset int `json:"offset"`
	Line   int `json:"line"`
	Column int `json:"column"`
}

type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

type Comment struct {
	Kind  int   `json:"kind"` // 0 for line comments, 1 for block comments.
	Value Text  `json:"value"`
	Range Range `json:"range"`
}

type Token struct {
	Kind            Kind       `json:"type"`
	Value           Text       `json:"value"`
	Index           int        `json:"index"`
	Range           Range      `json:"range"`
	LeadingComments *[]Comment `json:"leadingComments,omitempty"`
	StringQuote     Quote      `json:"stringQuote,omitempty"`
	Template        *Template  `json:"-"`
}

type Quote uint8

const (
	NoQuote Quote = iota
	SingleQuote
	DoubleQuote
)

func (quote Quote) MarshalJSON() ([]byte, error) {
	switch quote {
	case SingleQuote:
		return []byte(`"single"`), nil
	case DoubleQuote:
		return []byte(`"double"`), nil
	default:
		return []byte(`""`), nil
	}
}

func (t Token) Comments() []Comment {
	if t.LeadingComments == nil {
		return nil
	}
	return *t.LeadingComments
}

func (t *Token) setLeadingComments(comments []Comment) {
	if len(comments) > 0 {
		t.LeadingComments = &comments
	}
}

// Template records the raw chunks and interpolation starts before the lexer
// flattens ordinary template literals for the parser.
type Template struct {
	Start           Position
	Parts           []Text
	ArgumentOffsets []int
	End             Position
}

// Text retains individual UTF-16 code units, including unpaired surrogates.
type Text []uint16

func (t Text) String() string {
	var asciiBuffer [64]byte
	if len(t) <= len(asciiBuffer) {
		for i, unit := range t {
			if unit >= utf8.RuneSelf {
				return string(utf16.Decode(t))
			}
			asciiBuffer[i] = byte(unit)
		}
		return string(asciiBuffer[:len(t)])
	}
	return string(utf16.Decode(t))
}

func (t Text) MarshalJSON() ([]byte, error) {
	out := make([]byte, 0, len(t)+2)
	out = append(out, '"')
	for i := 0; i < len(t); i++ {
		r := rune(t[i])
		switch r {
		case '"', '\\':
			out = append(out, '\\', byte(r))
		case '\b':
			out = append(out, '\\', 'b')
		case '\f':
			out = append(out, '\\', 'f')
		case '\n':
			out = append(out, '\\', 'n')
		case '\r':
			out = append(out, '\\', 'r')
		case '\t':
			out = append(out, '\\', 't')
		default:
			if utf16.IsSurrogate(r) && i+1 < len(t) {
				if decoded := utf16.DecodeRune(r, rune(t[i+1])); decoded != utf8.RuneError {
					r = decoded
					i++
				}
			}
			if r < 32 || utf16.IsSurrogate(r) {
				out = append(out, '\\', 'u')
				hex := strconv.FormatInt(int64(r), 16)
				for j := len(hex); j < 4; j++ {
					out = append(out, '0')
				}
				out = append(out, hex...)
			} else {
				out = utf8.AppendRune(out, r)
			}
		}
	}
	return append(out, '"'), nil
}

func ascii(value string) Text {
	t := make(Text, len(value))
	for i := range value {
		t[i] = uint16(value[i])
	}
	return t
}

type Error struct {
	Message string
	Range   Range
}

func (e *Error) Error() string { return e.Message }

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

func (r *reader) fail(start Position, message string) {
	panic(&Error{Message: message, Range: Range{start, r.pos}})
}

func (r *reader) fragment(start Position, kind Kind, value Text) Token {
	return Token{Kind: kind, Value: value, Range: Range{start, r.pos}}
}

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

func (r *reader) readIdentifier() {
	for {
		c := r.identifierCode()
		if !IsIdentifierPart(c) {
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
		if l.skipTrivia(true) {
			continue
		}
		l.readCodeToken()
	}
	l.push(l.fragment(l.pos, EndOfFile, ascii("<eof>")))
	return l.tokens, nil
}

func (l *lexer) push(token Token) {
	token.Index = l.tokens.Len()
	if len(l.pending) > 0 {
		token.setLeadingComments(l.pending)
		l.pending = nil
	}
	l.tokens.append(token)
}

func (l *lexer) skipTrivia(shebang bool) bool {
	if whitespace(l.peek()) {
		l.readWhile(whitespace)
		return true
	}
	if comment, ok := l.comment(shebang, false); ok {
		l.pending = append(l.pending, comment)
		return true
	}
	return false
}

func (l *lexer) readCodeToken() {
	code := l.peek()
	var previous *Token
	if code == '/' || code == '`' || (code == '<' && l.options.JSX) {
		token := l.tokens.previous()
		previous = &token
	}
	switch {
	case l.options.JSX && code == '<' && allowsRegExp(previous) && (l.next() == '>' || identifierStart(l.next()) && !l.startsGenericSignature(previous)):
		l.jsxElement()
	case code == '\x60':
		for _, token := range l.template(previous) {
			l.push(token)
		}
	default:
		l.push(l.codeToken(previous, false))
	}
}

func syntheticSymbol(value string, at Position) Token {
	return Token{Kind: Symbol, Value: ascii(value), Range: Range{at, at}}
}

const symbolMaxLength = 4

// Keep longer operators before any prefix they share.
var operators = []string{
	">>>=", "**=", "||=", "&&=", "??=", "...", "..<", "===", "!==", "<<=", "<=>", ">>>", ">>=",
	"||", "|=", "&&", "&=", "^=", "+=", "++", "::", "??", "?.", "!.", "..", "==",
	"=>", "!=", "-=", "->", "--", "**", "*=", "/=", "%=", "<<", "<=", ">>", ">=",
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
	for _, operator := range operators {
		first := uint16(operator[0])
		prefixes[first] = append(prefixes[first], operator)
	}
	return prefixes
}()

func (r *reader) symbol() Text {
	start := r.pos
	next := r.source[r.pos.Offset:min(r.pos.Offset+symbolMaxLength, len(r.source))]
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
