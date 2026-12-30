package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) OverrideModifierActions(diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Program == nil {
		return nil
	}
	var actions []CodeAction
	for _, diagnostic := range diagnostics {
		if diagnostic.Source != "vexa-sema" || diagnostic.Code != analysis.CodeMissingOverrideModifier && !missingOverride.MatchString(diagnostic.Message) {
			continue
		}
		name, insert := d.overrideMemberAt(diagnostic.Range.Start)
		if name != "" {
			action := d.quickFix("Add 'override' to '"+name+"'", Edit{Range{insert, insert}, "override "})
			action.Diagnostics = append(action.Diagnostics, diagnostic.wire)
			actions = append(actions, action)
		}
	}
	return actions
}

func (d *Document) overrideMemberAt(position Position) (string, Position) {
	var bestRange Range
	var bestName string
	bestSize := -1
	syntax.Walk(d.Program, func(node syntax.Node) {
		span := LSPRange(node)
		if !span.contains(position) || bestSize >= 0 && rangeSize(span) >= bestSize {
			return
		}
		var name string
		switch member := node.(type) {
		case *syntax.Field:
			if !member.Override {
				name = member.Name.Name
			}
		case *syntax.Method:
			if !member.Override {
				name = member.Name.Name
			}
		default:
			return
		}
		bestRange, bestName, bestSize = span, name, rangeSize(span)
	})
	return bestName, bestRange.Start
}
