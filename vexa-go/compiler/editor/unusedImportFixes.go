package editor

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (d *Document) UnusedImportActions(diagnostics []ActionDiagnostic) []CodeAction {
	var actions []CodeAction
	if d == nil || d.Program == nil {
		return nil
	}
	for _, diagnostic := range diagnostics {
		if diagnostic.Code != analysis.CodeStyleUnusedImport {
			continue
		}
		for _, statement := range d.Program.Body {
			imported, ok := statement.(*syntax.Import)
			if !ok {
				continue
			}
			for _, identifier := range imported.BindingIdentifiers() {
				if LSPRange(identifier) == diagnostic.Range {
					action := d.quickFix(fmt.Sprintf("Remove unused import '%s'", identifier.Name), d.removeImportEdit(imported, identifier.Name))
					action.Diagnostics = []json.RawMessage{diagnostic.wire}
					actions = append(actions, action)
				}
			}
		}
	}
	return actions
}

func (d *Document) removeImportEdit(imported *syntax.Import, remove string) Edit {
	var clauses, specifiers []string
	if item := imported.DefaultImport; item != nil && item.Name != remove {
		clauses = append(clauses, item.Name)
	}
	if item := imported.NamespaceImport; item != nil && item.Name != remove {
		clauses = append(clauses, "* as "+item.Name)
	}
	for _, item := range imported.Specifiers {
		if item.BoundName().Name == remove {
			continue
		}
		value := item.Imported.Name
		if item.Local != nil && item.Local.Name != value {
			value += " as " + item.Local.Name
		}
		if item.TypeOnly {
			value = "type " + value
		}
		specifiers = append(specifiers, value)
	}
	if len(specifiers) > 0 {
		clauses = append(clauses, "{ "+strings.Join(specifiers, ", ")+" }")
	}
	span := LSPRange(imported)
	if len(clauses) == 0 {
		end := byteOffset(d.Source, span.End)
		if end < len(d.Source) && d.Source[end] == '\n' {
			span.End = Position{Line: span.End.Line + 1}
		}
		return Edit{span, ""}
	}
	head := "import "
	if imported.TypeOnly {
		head += "type "
	}
	return Edit{span, head + strings.Join(clauses, ", ") + " from \"" + imported.Path() + "\""}
}
