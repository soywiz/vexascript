package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
)

func extensionCompletionItem(member analysis.Extension) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 10, Detail: "Extension property: " + member.Receiver, SortText: "3-" + member.Name}
	if !member.Getter && member.Setter == "" {
		item.Kind = 2
		item.Detail = "Extension method: " + member.Receiver
		addCompletionCall(&item)
	}
	return item
}

func (w Workspace) extensionAutoImportCompletions(d *Document, accept func(analysis.Extension) bool, prefix string, scope []CompletionItem) []CompletionItem {
	path, ok := FilePath(d.URI)
	if !ok || len(w.Roots) == 0 {
		return nil
	}
	imported, _ := d.importedNamesAndPaths()
	for _, item := range scope {
		imported[item.Label] = true
	}
	var items []CompletionItem
	for importPath, module := range w.importSources(path) {
		for _, extension := range module.extensions {
			name := extension.Name
			if imported[name] || !strings.HasPrefix(strings.ToLower(name), prefix) || !accept(extension) {
				continue
			}
			item := extensionCompletionItem(extension)
			item.Detail = "Auto import extension from " + importPath
			item.SortText = "4-" + name
			item.AdditionalTextEdits = []Edit{d.importEdit(importCandidate{name: name, path: importPath})}
			items = append(items, item)
			imported[name] = true
		}
	}
	return items
}
