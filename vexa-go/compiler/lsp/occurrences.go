package lsp

import "github.com/soywiz/vexascript/vexa-go/compiler/editor"

type documentHighlight struct {
	Range editor.Range `json:"range"`
	Kind  int          `json:"kind"`
}

func documentHighlights(doc *editor.Document, position editor.Position) []documentHighlight {
	highlights := make([]documentHighlight, 0)
	if doc != nil {
		for _, reference := range doc.References(position, true) {
			// Use the strong occurrence style for every semantic reference.
			const writeKind = 3
			highlights = append(highlights, documentHighlight{reference.Range, writeKind})
		}
	}
	return highlights
}

type linkedEditingRange struct {
	Ranges      []editor.Range `json:"ranges"`
	WordPattern string         `json:"wordPattern"`
}

func linkedEditingRanges(doc *editor.Document, position editor.Position) *linkedEditingRange {
	if doc == nil {
		return nil
	}
	references := doc.References(position, true)
	if len(references) < 2 {
		return nil
	}
	ranges := make([]editor.Range, 0, len(references))
	for _, reference := range references {
		ranges = append(ranges, reference.Range)
	}
	return &linkedEditingRange{ranges, "[A-Za-z_][A-Za-z0-9_]*"}
}
