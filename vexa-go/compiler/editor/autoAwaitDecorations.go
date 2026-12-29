package editor

import (
	"cmp"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type AutoAwaitDecoration struct {
	Range   Range  `json:"range"`
	Message string `json:"message"`
}

func (d *Document) AutoAwaitDecorations(limit *Range) []AutoAwaitDecoration {
	decorations := make([]AutoAwaitDecoration, 0)
	if d == nil || d.Program == nil || d.Analysis == nil {
		return decorations
	}
	byLine := make(map[int]AutoAwaitDecoration)
	consider := func(anchor syntax.Node, message string) {
		token, _, found := d.Program.BoundaryTokens(anchor.Location())
		if !found {
			return
		}
		span := FromSourceRange(token.Range)
		start, end := span.Start, span.End
		if limit != nil && (end.Line < limit.Start.Line || start.Line > limit.End.Line) {
			return
		}
		if prior, exists := byLine[start.Line]; !exists || start.Character < prior.Range.Start.Character {
			byLine[start.Line] = AutoAwaitDecoration{Range: span, Message: message}
		}
	}

	for node := range d.Analysis.AutoAwaited {
		anchor := node
		if call, ok := node.(*syntax.Call); ok {
			anchor = call.Callee
		}
		if member, ok := anchor.(*syntax.Member); ok {
			anchor = member.Property
		}
		consider(anchor, "Implicit await: this Promise is automatically awaited inside a sync function")
	}
	for node := range d.Analysis.AsyncForStatements {
		consider(node, "Async iteration: this for loop iterates an AsyncIterator and suspends on each value")
	}
	syntax.Walk(d.Program, func(node syntax.Node) {
		if unary, ok := node.(*syntax.Unary); ok && unary.Operator == "await" {
			consider(node, "Awaited expression")
		}
	})
	for _, decoration := range byLine {
		decorations = append(decorations, decoration)
	}
	slices.SortFunc(decorations, func(a, b AutoAwaitDecoration) int {
		return cmp.Compare(a.Range.Start.Line, b.Range.Start.Line)
	})
	return decorations
}
