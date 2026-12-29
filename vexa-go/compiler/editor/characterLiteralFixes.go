package editor

import (
	"encoding/json"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) CharacterLiteralActions(diagnostics []ActionDiagnostic) []CodeAction {
	actions := make([]CodeAction, 0)
	if d == nil || d.Program == nil {
		return actions
	}
	seen := make(map[Range]bool)
	for _, diagnostic := range diagnostics {
		if diagnostic.Message != syntax.CharacterLiteralLengthError || seen[diagnostic.Range] {
			continue
		}
		start, end := byteOffset(d.Source, diagnostic.Range.Start), byteOffset(d.Source, diagnostic.Range.End)
		if start >= end {
			continue
		}
		tokens, err := lexer.Tokenize(d.Source[start:end], lexer.Options{JSX: true})
		if err != nil || tokens[0].Kind != lexer.Character {
			continue
		}
		replacement, _ := tokens[0].Value.MarshalJSON()
		action := d.quickFix("Convert to double-quoted string", Edit{diagnostic.Range, string(replacement)})
		action.Diagnostics = []json.RawMessage{diagnostic.wire}
		actions = append(actions, action)
		seen[diagnostic.Range] = true
	}
	return actions
}
