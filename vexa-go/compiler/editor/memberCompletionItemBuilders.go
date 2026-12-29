package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
)

func addCompletionCall(item *CompletionItem) {
	if strings.HasPrefix(item.Label, "[") {
		return
	}
	item.InsertText = strings.ReplaceAll(item.Label, "$", `\$`) + "($1)"
	item.InsertTextFormat = 2
	item.Command = &CompletionCommand{"Trigger parameter hints", "editor.action.triggerParameterHints"}
}

func runtimeCompletionItem(member analysis.RuntimeMember) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 5, SortText: "2-" + member.Name}
	owner := "Interface"
	if member.Class {
		owner = "Class"
	}
	if member.Method {
		item.Kind = 2
		item.Detail = owner + " method: " + member.Type
		if !member.Computed {
			addCompletionCall(&item)
		}
		return item
	}
	item.Detail = owner + " property: " + member.Type
	return item
}

func classCompletionItem(member analysis.ClassMember) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 5, SortText: member.Group + "-" + member.Name}
	if member.Method {
		item.Kind = 2
		item.Detail = "Class method: " + member.Type
		if member.Operator == "" {
			addCompletionCall(&item)
		}
		return item
	}
	item.Detail = "Class property: " + member.Type
	return item
}

func completionType(value string) string {
	if value == "" || value == "any" {
		return "unknown"
	}
	return value
}
