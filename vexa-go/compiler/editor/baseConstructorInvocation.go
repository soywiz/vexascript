package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) baseConstructorAt(p Position) (*syntax.Class, string) {
	var selected *syntax.Class
	caret := byteOffset(d.Source, p)
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !LSPRange(node).contains(p) {
			return false
		}
		class, ok := node.(*syntax.Class)
		if !ok || class.ExtendsType == nil || class.ExtendsArguments == nil {
			return true
		}
		start := class.ExtendsType.Range.End.Offset
		end := class.Range.End.Offset
		if start < 0 || caret <= start || end < caret || end > len(d.Source) {
			return true
		}
		tokens, err := lexer.Tokenize(d.Source[start:end], lexer.Options{})
		if err != nil || len(tokens) < 2 || tokens[0].Value.String() != "(" {
			return true
		}
		depth := 0
		for _, token := range tokens {
			if token.Kind != lexer.Symbol {
				continue
			}
			switch token.Value.String() {
			case "(":
				depth++
			case ")":
				depth--
				if depth == 0 {
					if caret <= start+token.Range.Start.Offset {
						selected = class
					}
					return false
				}
			}
		}
		return true
	}, nil)
	if selected == nil {
		return nil, ""
	}
	return selected, selected.BaseName()
}
