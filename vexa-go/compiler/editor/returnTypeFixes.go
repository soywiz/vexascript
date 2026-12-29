package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) returnTypeFix(name *syntax.Identifier, body *syntax.Block, async bool, position Position) *CodeAction {
	if name == nil || body == nil || d.Analysis == nil {
		return nil
	}
	close, ok := d.Program.ParameterClose(name.Range.End, body.Range.Start)
	if !ok {
		return nil
	}
	selection := FromSourceRange(lexer.Range{Start: name.Range.Start, End: close.Range.End})
	if !selection.contains(position) {
		return nil
	}
	inferred := d.Analysis.InferredReturnType(body, async)
	if inferred == "" {
		return nil
	}
	if async {
		inferred = "Promise<" + inferred + ">"
	}
	annotation := ": " + inferred
	action := d.quickFix("Add explicit return type '"+annotation+"'", Edit{Range{selection.End, selection.End}, annotation})
	return &action
}
