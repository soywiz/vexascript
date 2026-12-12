package formatting

import (
	"sort"
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

func markExpressionSpacing(program *syntax.Program, tokens []lexer.Token, starts map[int]separator, legacyTemplates bool) map[int]bool {
	skipped := make(map[int]bool)
	firstToken := func(offset int) int {
		return sort.Search(len(tokens), func(i int) bool { return tokens[i].Range.Start.Offset >= offset })
	}
	markToken := func(offset int, value string, gap separator) {
		if index := firstToken(offset); index < len(tokens) && tokens[index].Value.String() == value {
			starts[tokens[index].Range.Start.Offset] = gap
		}
	}
	markInlineBody := func(body syntax.Node) {
		if _, block := body.(*syntax.Block); !block {
			starts[body.Location().Start.Offset] = joined
		}
	}
	syntax.Walk(program, func(node syntax.Node) {
		switch node := node.(type) {
		case *syntax.Range:
			markToken(node.Start.Location().End.Offset, "...", spaced)
			markToken(node.Start.Location().End.Offset, "..<", spaced)
			starts[node.End.Location().Start.Offset] = spaced
		case *syntax.Array:
			close := firstToken(node.Range.End.Offset - 1)
			if len(node.Elements) > 0 && !arrayElementIsHole(node.Elements[len(node.Elements)-1]) &&
				close > 0 && close < len(tokens) && tokens[close].Value.String() == "]" &&
				tokens[close-1].Value.String() == "," && len(tokens[close-1].LeadingComments) == 0 {
				skipped[tokens[close-1].Range.Start.Offset] = true
			}
		case *syntax.Update:
			if node.Prefix {
				starts[node.Argument.Location().Start.Offset] = joined
			} else {
				markToken(node.Argument.Location().End.Offset, node.Operator, joined)
			}
		case *syntax.Parameter:
			if node.Optional {
				markToken(node.Name.Location().End.Offset, "?", joined)
			}
		case *syntax.Identifier:
			if strings.HasSuffix(node.Name, "?") {
				markToken(node.Range.End.Offset-1, "?", joined)
			}
		case *syntax.Conditional:
			markToken(node.Consequent.Location().End.Offset, ":", spaced)
		case *syntax.If:
			// Expression branches need a space after the closing parenthesis.
			if statement, ok := node.ThenBranch.(*syntax.Expression); ok && statement.Kind == syntax.ReturnStatement {
				markInlineBody(node.ThenBranch)
			}
		case *syntax.ForEach:
			markInlineBody(node.Body)
		case *syntax.ForLoop:
			for _, expression := range []syntax.Node{node.Condition, node.Update} {
				if expression != nil {
					starts[expression.Location().Start.Offset] = spaced
				}
			}
			if index := firstToken(node.Body.Location().Start.Offset); index > 1 && tokens[index-2].Value.String() == ";" {
				starts[tokens[index-1].Range.Start.Offset] = joined
			}
			markInlineBody(node.Body)
		case *syntax.Try:
			previous := node.TryBlock.Location().End.Offset
			if node.CatchClause != nil {
				markToken(previous, "catch", lineBreak)
				previous = node.CatchClause.Location().End.Offset
			}
			if node.FinallyBlock != nil {
				markToken(previous, "finally", lineBreak)
			}
		case *syntax.Match:
			if token := firstToken(node.Range.Start.Offset); !legacyTemplates && token < len(tokens) {
				markToken(tokens[token].Range.End.Offset, "(", spaced)
			}
			markMatch(node, tokens, firstToken, starts)
		}
	})
	return skipped
}

func arrayElementIsHole(element syntax.Node) bool {
	base, ok := element.(syntax.Base)
	return ok && base.Kind == syntax.ArrayHole
}

func markMatch(node *syntax.Match, tokens []lexer.Token, firstToken func(int) int, starts map[int]separator) {
	start := firstToken(node.Range.Start.Offset)
	if node.Subject != nil {
		start = firstToken(node.Subject.Location().End.Offset)
	}
	for start < len(tokens) && (tokens[start].Kind != lexer.Symbol || tokens[start].Value.String() != "{") {
		start++
	}
	start++
	for _, arm := range node.Arms {
		if start >= len(tokens) {
			return
		}
		starts[tokens[start].Range.Start.Offset] = lineBreak
		_, conditionPattern := arm.Condition.(*syntax.Is)
		if arm.Pattern != nil || conditionPattern {
			body := firstToken(arm.Body.Location().Start.Offset)
			for i := start; i < body; i++ {
				if tokens[i].Kind != lexer.Symbol {
					continue
				}
				switch tokens[i].Value.String() {
				case "{":
					starts[tokens[i+1].Range.Start.Offset] = spaced
				case "}":
					starts[tokens[i].Range.Start.Offset] = spaced
				}
			}
		}
		start = firstToken(arm.Body.Location().End.Offset)
		if start < len(tokens) && tokens[start].Kind == lexer.Symbol && (tokens[start].Value.String() == "," || tokens[start].Value.String() == ";") {
			start++
		}
	}
}
