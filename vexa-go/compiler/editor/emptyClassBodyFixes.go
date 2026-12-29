package editor

import (
	"unicode"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) emptyClassFix(source []uint16, node *syntax.Class) *CodeAction {
	start, end := node.Range.Start.Offset, node.Range.End.Offset
	if len(node.Members) != 0 || len(node.InitBlocks) != 0 || end <= start || source[end-1] != '}' {
		return nil
	}
	open := end - 2
	for open >= start && unicode.IsSpace(rune(source[open])) {
		open--
	}
	if open < start || source[open] != '{' {
		return nil
	}
	for open > start && unicode.IsSpace(rune(source[open-1])) {
		open--
	}
	action := d.quickFix("Remove empty class body", Edit{sourceOffsetRange(source, open, end), ""})
	return &action
}
