package lexer

import (
	"iter"
	"strconv"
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
	Topic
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

type packedPosition struct {
	offset, line, column uint32
}

func storePosition(position Position) packedPosition {
	return packedPosition{uint32(position.Offset), uint32(position.Line), uint32(position.Column)}
}

func (p packedPosition) position() Position {
	return Position{int(p.offset), int(p.line), int(p.column)}
}

type packedToken struct {
	value      Text
	start, end packedPosition
	metadata   uint32
	kind       Kind
	quote      Quote
}

type tokenMetadata struct {
	comments *[]Comment
	template *Template
}

// TokenBuffer retains compact source ranges and stores comment and template
// metadata only for tokens that need it.
type TokenBuffer struct {
	packed   []packedToken
	wide     []Token
	metadata []tokenMetadata
}

func newTokenBuffer(capacity int, compact bool) *TokenBuffer {
	if compact {
		return &TokenBuffer{packed: make([]packedToken, 0, capacity)}
	}
	return &TokenBuffer{wide: make([]Token, 0, capacity)}
}

func (b *TokenBuffer) append(token Token) {
	if b.wide != nil {
		b.wide = append(b.wide, token)
		return
	}
	entry := packedToken{
		value: token.Value, start: storePosition(token.Range.Start), end: storePosition(token.Range.End),
		kind: token.Kind, quote: token.StringQuote,
	}
	if token.LeadingComments != nil || token.Template != nil {
		b.metadata = append(b.metadata, tokenMetadata{token.LeadingComments, token.Template})
		entry.metadata = uint32(len(b.metadata))
	}
	b.packed = append(b.packed, entry)
}

func (b *TokenBuffer) Len() int {
	if b == nil {
		return 0
	}
	return len(b.packed) + len(b.wide)
}

func (b *TokenBuffer) KindAt(index int) Kind {
	if b.wide != nil {
		return b.wide[index].Kind
	}
	return b.packed[index].kind
}

func (b *TokenBuffer) TextAt(index int) Text {
	if b.wide != nil {
		return b.wide[index].Value
	}
	return b.packed[index].value
}

func (b *TokenBuffer) StartAt(index int) Position {
	if b.wide != nil {
		return b.wide[index].Range.Start
	}
	return b.packed[index].start.position()
}

func (b *TokenBuffer) EndAt(index int) Position {
	if b.wide != nil {
		return b.wide[index].Range.End
	}
	return b.packed[index].end.position()
}

func (b *TokenBuffer) At(index int) Token {
	if b.wide != nil {
		return b.wide[index]
	}
	entry := b.packed[index]
	token := Token{
		Kind: entry.kind, Value: entry.value, Index: index, StringQuote: entry.quote,
		Range: Range{entry.start.position(), entry.end.position()},
	}
	if entry.metadata != 0 {
		metadata := b.metadata[entry.metadata-1]
		token.LeadingComments, token.Template = metadata.comments, metadata.template
	}
	return token
}

func (b *TokenBuffer) previous() Token {
	if len(b.packed) > 0 {
		entry := b.packed[len(b.packed)-1]
		return Token{Kind: entry.kind, Value: entry.value}
	}
	if len(b.wide) > 0 {
		return b.wide[len(b.wide)-1]
	}
	return Token{Kind: EndOfFile}
}

func (b *TokenBuffer) All(start, end int) iter.Seq[Token] {
	return func(yield func(Token) bool) {
		for index := start; index < end; index++ {
			if !yield(b.At(index)) {
				return
			}
		}
	}
}

func (b *TokenBuffer) Slice(start, end int) []Token {
	if start == end {
		return nil
	}
	if b.wide != nil {
		return b.wide[start:end]
	}
	tokens := make([]Token, end-start)
	for index := range tokens {
		tokens[index] = b.At(start + index)
	}
	return tokens
}

func (r *reader) fail(start Position, message string) {
	panic(&Error{Message: message, Range: Range{start, r.pos}})
}

func (r *reader) fragment(start Position, kind Kind, value Text) Token {
	return Token{Kind: kind, Value: value, Range: Range{start, r.pos}}
}

func (l *lexer) push(token Token) {
	token.Index = l.tokens.Len()
	if len(l.pending) > 0 {
		token.setLeadingComments(l.pending)
		l.pending = nil
	}
	l.tokens.append(token)
}
