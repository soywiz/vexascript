package editor

import (
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) DuplicateFieldActions(position Position, diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Program == nil || len(diagnostics) == 0 {
		return nil
	}
	var actions []CodeAction
	for _, diagnostic := range diagnostics {
		if diagnostic.Code != analysis.CodeDuplicateClassVariable || !diagnostic.Range.contains(position) {
			continue
		}
		var selected *syntax.Field
		syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
			if selected != nil || !LSPRange(node).contains(diagnostic.Range.Start) {
				return false
			}
			if field, ok := node.(*syntax.Field); ok && LSPRange(field.Name) == diagnostic.Range {
				selected = field
				return false
			}
			return true
		}, nil)
		if selected == nil {
			continue
		}
		source := utf16.Encode([]rune(d.Source))
		start, end := selected.Range.Start.Offset, selected.Range.End.Offset
		for start > 0 && source[start-1] != '\n' {
			start--
		}
		for end < len(source) && source[end] != '\n' {
			end++
		}
		if end < len(source) {
			end++
		} else {
			end = selected.Range.End.Offset
		}
		action := d.quickFix("Remove duplicate class variable '"+selected.Name.Name+"'", Edit{Range: sourceOffsetRange(source, start, end)})
		action.Diagnostics = append(action.Diagnostics, diagnostic.wire)
		actions = append(actions, action)
	}
	return actions
}
