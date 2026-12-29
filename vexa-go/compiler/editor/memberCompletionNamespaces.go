package editor

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
)

func completionNamespacePath(text string) string {
	start := completionPrefixStart(text, len(text))
	for start > 0 && text[start-1] == '.' {
		start = completionPrefixStart(text, start-1)
	}
	return text[start:]
}

func namespaceCompletionItem(member analysis.NamespaceMember) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 6, Detail: "Namespace " + member.Kind}
	if member.Type != "" {
		item.Detail += ": " + member.Type
	}
	switch {
	case member.Kind == "function" || member.Callable:
		item.Kind = 3
		addCompletionCall(&item)
	case member.Kind == "class":
		item.Kind = 7
	case member.Kind == "namespace":
		item.Kind, item.Detail = 9, "Namespace"
	}
	return item
}
