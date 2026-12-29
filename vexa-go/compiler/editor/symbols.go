package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type DocumentSymbol struct {
	Name           string            `json:"name"`
	Kind           int               `json:"kind"`
	Range          Range             `json:"range"`
	SelectionRange Range             `json:"selectionRange"`
	Children       *[]DocumentSymbol `json:"children,omitempty"`
}

type WorkspaceSymbol struct {
	Name          string   `json:"name"`
	Kind          int      `json:"kind"`
	Location      Location `json:"location"`
	ContainerName string   `json:"containerName,omitempty"`
}

func WorkspaceSymbols(root, query string) []WorkspaceSymbol {
	query = strings.ToLower(query)
	symbols := make([]WorkspaceSymbol, 0)
	for _, path := range workspaceSources([]string{root}) {
		doc, err := FromDisk(path)
		if err != nil {
			continue
		}
		for _, symbol := range doc.Symbols() {
			if strings.Contains(strings.ToLower(symbol.Name), query) {
				symbols = append(symbols, WorkspaceSymbol{symbol.Name, symbol.Kind, Location{doc.URI, symbol.SelectionRange}, ""})
			}
			if symbol.Children != nil {
				for _, child := range *symbol.Children {
					if strings.Contains(strings.ToLower(child.Name), query) {
						kind := 13
						if child.Kind == 6 {
							kind = 12
						}
						symbols = append(symbols, WorkspaceSymbol{child.Name, kind, Location{doc.URI, child.SelectionRange}, symbol.Name})
					}
				}
			}
		}
	}
	return symbols
}

func (d *Document) Symbols() []DocumentSymbol {
	symbols := make([]DocumentSymbol, 0)
	if d.Program == nil {
		return symbols
	}
	for _, node := range d.Program.Body {
		if export, ok := node.(*syntax.Export); ok {
			node = export.Declaration
		}
		switch n := node.(type) {
		case *syntax.Class:
			children := make([]DocumentSymbol, 0, len(n.Members))
			for _, member := range n.Members {
				switch m := member.(type) {
				case *syntax.Field:
					children = append(children, DocumentSymbol{m.Name.Name, 8, LSPRange(m), LSPRange(m.Name), nil})
				case *syntax.Method:
					kind := 6
					if m.Accessor != "" {
						kind = 7
					}
					span, selection := LSPRange(m), LSPRange(m.Name)
					if compare(selection.Start, span.Start) < 0 {
						span.Start = selection.Start
					}
					if compare(selection.End, span.End) > 0 {
						span.End = selection.End
					}
					children = append(children, DocumentSymbol{m.Name.Name, kind, span, selection, nil})
				}
			}
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 5, LSPRange(n), LSPRange(n.Name), &children})
		case *syntax.Interface:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.TypeAlias:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.Variable:
			for _, declarator := range n.Declarators() {
				for _, name := range syntax.BindingIdentifiers(declarator.Name) {
					symbols = append(symbols, DocumentSymbol{name.Name, 13, LSPRange(declarator), LSPRange(name), nil})
				}
			}
		case *syntax.Function:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 12, LSPRange(n), LSPRange(n.Name), nil})
		}
	}
	return symbols
}
