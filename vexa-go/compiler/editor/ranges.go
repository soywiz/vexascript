package editor

import (
	"cmp"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Position struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

type Location struct {
	URI   string `json:"uri"`
	Range Range  `json:"range"`
}

func compare(a, b Position) int {
	if a.Line != b.Line {
		return cmp.Compare(a.Line, b.Line)
	}
	return cmp.Compare(a.Character, b.Character)
}

func (r Range) contains(p Position) bool {
	return compare(r.Start, p) <= 0 && compare(p, r.End) <= 0
}

func FromSourceRange(location lexer.Range) Range {
	return Range{Position{location.Start.Line, location.Start.Column}, Position{location.End.Line, location.End.Column}}
}

func LSPRange(node syntax.Node) Range { return FromSourceRange(node.Location()) }
