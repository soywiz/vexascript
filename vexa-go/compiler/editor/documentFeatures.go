package editor

import (
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type DocumentHighlight struct {
	Range Range `json:"range"`
	Kind  int   `json:"kind"`
}

func (d *Document) DocumentHighlights(position Position) []DocumentHighlight {
	ranges := d.collectReferenceRanges(position)
	highlights := make([]DocumentHighlight, len(ranges))
	// Use the strong occurrence style for every semantic reference.
	const writeKind = 3
	for i, span := range ranges {
		highlights[i] = DocumentHighlight{span, writeKind}
	}
	return highlights
}

type LinkedEditingRanges struct {
	Ranges      []Range `json:"ranges"`
	WordPattern string  `json:"wordPattern"`
}

func (d *Document) LinkedEditingRanges(position Position) *LinkedEditingRanges {
	ranges := d.collectReferenceRanges(position)
	if len(ranges) < 2 {
		return nil
	}
	return &LinkedEditingRanges{ranges, "[A-Za-z_][A-Za-z0-9_]*"}
}

type FoldingRange struct {
	StartLine      int    `json:"startLine"`
	StartCharacter int    `json:"startCharacter"`
	EndLine        int    `json:"endLine"`
	EndCharacter   int    `json:"endCharacter"`
	Kind           string `json:"kind"`
}

func (d *Document) FoldingRanges() []FoldingRange {
	ranges := make([]FoldingRange, 0)
	if d == nil || d.Program == nil {
		return ranges
	}
	tokens, _ := lexer.Tokenize(d.Source, d.lexerOptions())
	comments := make(map[int][]lexer.Comment)
	for _, token := range tokens {
		if leading := token.Comments(); len(leading) > 0 {
			comments[token.Range.Start.Offset] = leading
		}
	}
	appendRange := func(loc lexer.Range, kind string) {
		if loc.Start.Line < loc.End.Line {
			ranges = append(ranges, FoldingRange{loc.Start.Line, loc.Start.Column, loc.End.Line, loc.End.Column, kind})
		}
	}
	syntax.Walk(d.Program, func(node syntax.Node) {
		loc := node.Location()
		switch node.(type) {
		case *syntax.Array, *syntax.Block, *syntax.Class, *syntax.Interface, *syntax.JSX, *syntax.Fragment, *syntax.Object:
			appendRange(loc, "region")
		}
		for _, comment := range comments[loc.Start.Offset] {
			appendRange(comment.Range, "comment")
		}
		delete(comments, loc.Start.Offset)
	})
	return ranges
}

type SelectionRange struct {
	Range  Range           `json:"range"`
	Parent *SelectionRange `json:"parent,omitempty"`
}

func (d *Document) SelectionRanges(points []Position) []SelectionRange {
	selections := make([]SelectionRange, 0, len(points))
	if d == nil || d.Program == nil {
		return selections
	}
	for _, point := range points {
		containing := make([]Range, 0)
		seen := make(map[Range]bool)
		syntax.Walk(d.Program, func(node syntax.Node) {
			location := LSPRange(node)
			if location.contains(point) && !seen[location] {
				seen[location] = true
				containing = append(containing, location)
			}
		})
		slices.SortStableFunc(containing, func(left, right Range) int {
			return rangeSize(left) - rangeSize(right)
		})
		var parent *SelectionRange
		for i := len(containing) - 1; i >= 0; i-- {
			parent = &SelectionRange{containing[i], parent}
		}
		if parent == nil {
			parent = &SelectionRange{Range: Range{point, point}}
		}
		selections = append(selections, *parent)
	}
	return selections
}

func rangeSize(r Range) int {
	return (r.End.Line-r.Start.Line)*100_000 + r.End.Character - r.Start.Character
}
