package editor

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) literalQuoteAt(value syntax.Node, position Position) lexer.Quote {
	literal, ok := value.(*syntax.Literal)
	if !ok || literal.Kind != syntax.StringLiteral {
		return lexer.NoQuote
	}
	span := LSPRange(literal)
	if compare(span.Start, position) >= 0 || compare(position, span.End) >= 0 {
		return lexer.NoQuote
	}
	token, _, _ := d.Program.BoundaryTokens(value.Location())
	return token.StringQuote
}

func quotedLiteralContent(insert string, quote lexer.Quote) string {
	content := insert[1 : len(insert)-1]
	if quote == lexer.SingleQuote {
		return strings.ReplaceAll(content, "'", "\\'")
	}
	return content
}

func (d *Document) buildLiteralCompletionItems(position Position) ([]CompletionItem, bool) {
	var best *analysis.LiteralContext
	var bestSize int
	for i := range d.Analysis.LiteralContexts {
		context := &d.Analysis.LiteralContexts[i]
		span := LSPRange(context.Value)
		if !span.contains(position) {
			continue
		}
		if size := rangeSize(span); best == nil || size <= bestSize {
			best = context
			bestSize = size
		}
	}
	items := make([]CompletionItem, 0)
	if best == nil {
		return items, false
	}
	quote := d.literalQuoteAt(best.Value, position)
	quoted := quote != lexer.NoQuote
	for _, choice := range best.LiteralTypes() {
		label, insert := choice.Type, choice.Type
		if value, err := strconv.Unquote(insert); err == nil {
			label = value
			if quoted {
				insert = quotedLiteralContent(insert, quote)
			}
		} else if quoted {
			continue
		}
		items = append(items, CompletionItem{Label: label, Kind: 12, Detail: "Allowed value: " + choice.Type, InsertText: insert, SortText: "0-literal-" + label})
	}
	return items, quoted
}
