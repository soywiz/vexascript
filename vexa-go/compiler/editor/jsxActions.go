package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) missingJSXPropActions(diagnostics []ActionDiagnostic) []CodeAction {
	var actions []CodeAction
	seen := make(map[*syntax.JSX]bool)
	for _, diagnostic := range diagnostics {
		if !strings.HasPrefix(diagnostic.Message, "Missing required argument for parameter '") {
			continue
		}
		for _, element := range d.Analysis.JSXElements {
			if seen[element] || element.Reference == nil || !LSPRange(element.Reference).contains(diagnostic.Range.Start) {
				continue
			}
			seen[element] = true
			if edit, ok := d.missingJSXPropsEdit(element); ok {
				actions = append(actions, d.quickFix("Add missing props to '"+element.TagName+"'", edit))
			}
		}
	}
	return actions
}

func (d *Document) missingJSXPropsEdit(element *syntax.JSX) (Edit, bool) {
	provided := make(map[string]bool)
	anchor := element.Reference.Location().End
	for _, node := range element.Attributes {
		if attribute, ok := node.(*syntax.JSXAttribute); ok {
			provided[attribute.Name] = true
		}
		anchor = node.Location().End
	}
	var replacement strings.Builder
	for _, property := range d.Analysis.JSXRequiredLocalProps(element) {
		if !provided[property.Name] {
			replacement.WriteByte(' ')
			replacement.WriteString(property.Name)
			replacement.WriteString(jsxPropPlaceholder(property.Type))
		}
	}
	return insertionAt(anchor, replacement.String()), replacement.Len() > 0
}

func jsxPropPlaceholder(typeName string) string {
	switch normalized := strings.TrimSpace(typeName); normalized {
	case "string":
		return "=\"\""
	case "boolean":
		return "={false}"
	case "int", "number", "numeric", "bigint", "long":
		return "={0}"
	default:
		if strings.Contains(normalized, "=>") {
			return "={() => {}}"
		}
		if strings.HasPrefix(normalized, "{") {
			return "={{}}"
		}
		return "={undefined}"
	}
}
