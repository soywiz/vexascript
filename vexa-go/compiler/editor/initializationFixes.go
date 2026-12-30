package editor

import (
	"encoding/json"
	"regexp"
	"slices"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var varDeclarationKeyword = regexp.MustCompile(`\bvar\b`)

func (d *Document) InitializationActions(diagnostics []ActionDiagnostic) []CodeAction {
	actions := make([]CodeAction, 0)
	if d == nil || d.Program == nil || len(diagnostics) == 0 {
		return actions
	}
	source := utf16.Encode([]rune(d.Source))
	seen := make(map[int]bool)
	for _, diagnostic := range diagnostics {
		if diagnostic.Code != analysis.CodeVariableUsedBeforeInitialization && diagnostic.Code != analysis.CodeClassFieldNotInitialized {
			continue
		}
		start, end := d.initializationOffsets(diagnostic)
		if start < 0 || end < start || end > len(source) {
			continue
		}
		head := string(utf16.Decode(source[start:end]))
		keyword := varDeclarationKeyword.FindStringIndex(head)
		if keyword == nil {
			continue
		}
		insert := start + len(utf16.Encode([]rune(head[:keyword[1]])))
		if seen[insert] || insert < len(source) && source[insert] == '!' {
			continue
		}
		seen[insert] = true
		action := d.quickFix("Change 'var' to 'var!'", Edit{Range: sourceOffsetRange(source, insert, insert), NewText: "!"})
		action.Diagnostics = append(action.Diagnostics, diagnostic.wire)
		actions = append(actions, action)
	}
	return actions
}

func (d *Document) initializationOffsets(diagnostic ActionDiagnostic) (int, int) {
	var data struct {
		Keyword *int `json:"declarationKeywordOffset"`
		Name    *int `json:"declarationNameOffset"`
	}
	_ = json.Unmarshal(diagnostic.Data, &data)
	if data.Keyword != nil && data.Name != nil {
		return *data.Keyword, *data.Name
	}
	start, end := -1, -1
	if binding, _ := d.bindingAt(diagnostic.Range.Start); binding != nil && binding.Name != nil {
		syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
			if start >= 0 {
				return false
			}
			switch candidate := node.(type) {
			case *syntax.Field:
				if candidate.Name == binding.Name {
					start = candidate.Range.Start.Offset
				}
			case *syntax.Variable:
				for _, declarator := range candidate.Declarators() {
					if slices.Contains(syntax.BindingIdentifiers(declarator.Name), binding.Name) {
						start = candidate.Range.Start.Offset
						break
					}
				}
			}
			return true
		}, nil)
		if start >= 0 {
			end = binding.Name.Range.Start.Offset
		}
	}
	if data.Keyword != nil {
		start = *data.Keyword
		if end < 0 {
			end = start + 3
		}
	}
	if data.Name != nil {
		end = *data.Name
	}
	return start, end
}
