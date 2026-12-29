package editor

import (
	"fmt"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) Rename(doc *Document, position Position, newName string) (*WorkspaceEdit, error) {
	tokens, err := lexer.Tokenize(newName, lexer.Options{})
	if err != nil || len(tokens) != 2 || tokens[0].Kind != lexer.Identifier || tokens[0].Value.String() != newName {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if _, err := syntax.Parse("let "+newName+" = 0", lexer.Options{}); err != nil {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if references, found := doc.specialReferences(position, true, &w); found {
		return workspaceRenameEdit(references, newName), nil
	}
	binding, identifier := doc.bindingAt(position)
	if target := w.memberSymbolAt(doc, binding); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, identifier.Name, true), newName), nil
	}
	if target, property := doc.renameableMember(doc.memberAt(position)); target != nil {
		return workspaceRenameEdit(w.memberReferences(doc, *target, property.name, true), newName), nil
	}
	if target, local := doc.referenceTypeAt(position, binding); target != nil && (local || target.renameable()) {
		query := typeReferenceQuery{typeNavigation: target, includeDeclaration: true, rename: true, localAlias: local}
		return workspaceRenameEdit(w.typeReferences(doc, query), newName), nil
	}
	target := w.referenceTarget(doc, binding, position)
	if _, specifier := namedImport(binding); target.binding == nil && specifier != nil && specifier.Local == nil {
		return nil, fmt.Errorf("Cannot rename %q without its source declaration", specifier.Imported.Name)
	}
	references := w.referencesTo(doc, binding, target, true, true)
	if target.binding != nil && !slices.Contains(references, Location{target.doc.URI, LSPRange(target.binding.Name)}) {
		return nil, nil
	}
	return workspaceRenameEdit(references, newName), nil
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
