package editor

import (
	"fmt"
	"regexp"
	"unicode/utf16"

	"github.com/soywiz/vexascript/internal/syntax"
)

const RefreshDiagnosticsCommand = "vexa.refreshDiagnostics"

var assignmentMismatchMessage = regexp.MustCompile(`^Type '(.+)' is not assignable to type '(.+)'$`)

func (w Workspace) TypeActions(d *Document, diagnostics []ActionDiagnostic) []CodeAction {
	if d == nil || d.Program == nil || d.Analysis == nil || len(diagnostics) == 0 {
		return nil
	}
	var actions []CodeAction
	seen := make(map[string]bool)
	hierarchy := newMethodHierarchy(w, d)
	for _, diagnostic := range diagnostics {
		if diagnostic.Source != "vexa-sema" {
			continue
		}
		var action CodeAction
		if diagnostic.Code == "MYL2023" {
			action = d.addParamAny(diagnostic.Range)
		} else if mismatch := assignmentMismatchMessage.FindStringSubmatch(diagnostic.Message); mismatch != nil && mismatch[1] != "unknown" {
			action = hierarchy.changeFieldType(d, diagnostic.Range, mismatch[1], mismatch[2])
		}
		if action.Title == "" {
			continue
		}
		for uri, edits := range action.Edit.Changes {
			key := fmt.Sprintf("%s:%s:%v", uri, action.Title, edits[0].Range)
			if !seen[key] {
				actions = append(actions, action)
				seen[key] = true
			}
		}
	}
	return actions
}

func (d *Document) addParamAny(diagnostic Range) CodeAction {
	var selected *syntax.Parameter
	syntax.Walk(d.Program, func(node syntax.Node) {
		parameter, ok := node.(*syntax.Parameter)
		if !ok || parameter.TypeAnnotation != nil {
			return
		}
		if name, ok := parameter.Name.(*syntax.Identifier); ok && name.Name != "this" && containsRange(LSPRange(name), diagnostic) {
			selected = parameter
		}
	})
	if selected == nil {
		return CodeAction{}
	}
	offset := selected.Name.Location().End.Offset
	source := utf16.Encode([]rune(d.Source))
	if offset < len(source) && selected.Optional && source[offset] == '?' {
		offset++
	}
	return d.quickFix("Add explicit parameter type ': any'", Edit{sourceOffsetRange(source, offset, offset), ": any"})
}

func containsRange(outer, inner Range) bool {
	return outer.contains(inner.Start) && outer.contains(inner.End)
}

func (h *methodHierarchy) changeFieldType(d *Document, diagnostic Range, sourceType, targetType string) CodeAction {
	var field *syntax.Field
	var assignment *syntax.Member
	syntax.Walk(d.Program, func(node syntax.Node) {
		switch candidate := node.(type) {
		case *syntax.Field:
			name := LSPRange(candidate.Name)
			if candidate.Initializer != nil && (containsRange(diagnostic, name) || containsRange(name, diagnostic)) {
				field = candidate
			}
		case *syntax.Binary:
			if candidate.Kind == syntax.AssignmentExpression && containsRange(diagnostic, LSPRange(candidate.Right)) {
				if member, ok := candidate.Left.(*syntax.Member); ok && !member.Computed {
					assignment = member
				}
			}
		}
	})
	if field != nil {
		for _, class := range d.classDeclarations() {
			for _, member := range class.Members {
				if field == member {
					return fieldTypeAction(d.URI, class.Name.Name, field.Name, field.TypeAnnotation, sourceType, targetType)
				}
			}
		}
	}
	if assignment == nil {
		return CodeAction{}
	}
	name, ok := assignment.Property.(*syntax.Identifier)
	if !ok {
		return CodeAction{}
	}
	receiver := d.Analysis.TextualType(assignment.Object)
	seen := make(map[*methodType]bool)
	for owner := h.resolveType(h.path, receiver, false); owner != nil && !seen[owner]; {
		seen[owner] = true
		class := h.document(owner.path).classDeclarations()[owner.name]
		if class == nil {
			break
		}
		for _, parameter := range class.PrimaryParameters {
			if parameter.Name.Name == name.Name {
				return fieldTypeAction(URI(owner.path), owner.name, parameter.Name, parameter.TypeAnnotation, sourceType, targetType)
			}
		}
		for _, node := range class.Members {
			if field, ok := node.(*syntax.Field); ok && field.Name.Name == name.Name {
				return fieldTypeAction(URI(owner.path), owner.name, field.Name, field.TypeAnnotation, sourceType, targetType)
			}
		}
		if owner.base == nil {
			break
		}
		owner = h.resolveType(owner.path, owner.base.Name, false)
	}
	return CodeAction{}
}

func fieldTypeAction(uri, class string, name, annotation *syntax.Identifier, sourceType, targetType string) CodeAction {
	position := LSPRange(name).End
	edit := Edit{Range{position, position}, ": " + sourceType}
	if annotation != nil {
		edit = Edit{LSPRange(annotation), sourceType}
	}
	return CodeAction{
		Title:   fmt.Sprintf("Change type of '%s.%s: %s' to '%s'", class, name.Name, targetType, sourceType),
		Kind:    "quickfix",
		Edit:    WorkspaceEdit{Changes: map[string][]Edit{uri: {edit}}},
		Command: &CodeActionCommand{Title: "Refresh diagnostics", Command: RefreshDiagnosticsCommand},
	}
}
