package lexer

import "iter"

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
