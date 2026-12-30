package editor

import (
	"slices"
	"strings"
)

func (w Workspace) buildAutoImportCompletionItems(doc *Document, prefix string, visible map[string]bool) []CompletionItem {
	path, ok := FilePath(doc.URI)
	if !ok || prefix == "" {
		return nil
	}
	imported, paths := doc.importedNamesAndPaths()
	candidates := w.importCandidates(path, paths, func(name string) bool {
		return strings.HasPrefix(name, prefix) && !visible[name] && !imported[name]
	})
	names := make([]string, 0, len(candidates))
	for name := range candidates {
		names = append(names, name)
	}
	slices.Sort(names)
	var items []CompletionItem
	for _, name := range names {
		for _, candidate := range candidates[name] {
			item := CompletionItem{
				Label: name, Kind: 6, Detail: "Auto import from " + candidate.path,
				SortText: "8-" + name, AdditionalTextEdits: []Edit{doc.importEdit(candidate)},
			}
			switch candidate.kind {
			case 5:
				item.Kind = 7
			case 11:
				item.Kind = 8
			case 12:
				item.Kind = 3
				addCompletionCall(&item)
			}
			items = append(items, item)
		}
	}
	return items
}
