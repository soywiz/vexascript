package editor

import (
	"fmt"
	"regexp"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) PrepareRename(doc *Document, position Position) *RenamePreparation {
	if _, local := w.reexportAt(doc, position, true); local != nil {
		return &RenamePreparation{Range: LSPRange(local), Placeholder: local.Name}
	}
	return doc.PrepareRename(position)
}

// Contextual VexaScript keywords such as fun can still be legal bindings.
// A strict JavaScript module must also accept the emitted identifier.
var reservedBindingName = regexp.MustCompile(`^(arguments|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|eval|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$`)

func (w Workspace) Rename(doc *Document, position Position, newName string) (*WorkspaceEdit, error) {
	tokens, err := lexer.Tokenize(newName, lexer.Options{})
	if err != nil || len(tokens) != 2 || tokens[0].Kind != lexer.Identifier || tokens[0].Value.String() != newName {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if _, err := syntax.Parse("let "+newName+" = 0", lexer.Options{}); err != nil {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if target, _ := doc.bindingAt(position); target != nil && !target.ImplicitReceiver() && target.Name.Name != newName {
		switch target.Kind {
		case "val", "var", "let", "const", "parameter", "function":
			if reservedBindingName.MatchString(newName) {
				return nil, fmt.Errorf("Invalid identifier %q", newName)
			}
			if doc.Analysis.HasRenameConflict(target, newName) {
				return nil, fmt.Errorf("Identifier %q is already in scope", newName)
			}
		}
	}
	locations, err := w.resolveReferencesAcrossFiles(doc, position, true, true)
	if err != nil {
		return nil, err
	}
	return workspaceRenameEdit(locations, newName), nil
}

func workspaceRenameEdit(references []Location, newName string) *WorkspaceEdit {
	if len(references) == 0 {
		return nil
	}
	edit := &WorkspaceEdit{Changes: make(map[string][]Edit)}
	for _, ref := range references {
		if _, present := edit.Changes[ref.URI]; !present {
			edit.Order = append(edit.Order, ref.URI)
		}
		edit.Changes[ref.URI] = append(edit.Changes[ref.URI], Edit{Range: ref.Range, NewText: newName})
	}
	return edit
}
