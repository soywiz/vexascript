package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) argumentCompletions(d *Document, position Position) ([]CompletionItem, string) {
	context := d.findInvocationContext(position)
	if context == nil {
		return nil, ""
	}
	if _, annotation := context.node.(*syntax.AnnotationApplication); annotation {
		return nil, ""
	}
	help := w.signatureHelpForInvocation(d, context)
	if help == nil {
		return nil, ""
	}
	parameters := help.Signatures[help.ActiveSignature].Parameters
	var expected string
	index := context.argumentParameterIndex(parameters)
	if index < len(parameters) && context.activeParameter < len(context.arguments) && LSPRange(context.arguments[context.activeParameter]).contains(position) {
		_, expected, _ = strings.Cut(parameters[index].Label, ": ")
	}
	return buildNamedArgumentCompletionItems(parameters), expected
}

func buildNamedArgumentCompletionItems(parameters []ParameterInformation) []CompletionItem {
	items := make([]CompletionItem, 0, len(parameters))
	for _, parameter := range parameters {
		name, valueType, typed := strings.Cut(parameter.Label, ": ")
		name = strings.TrimSuffix(name, "?")
		if !typed || name == "" || symbolPrefix.FindString(name) != name {
			continue
		}
		items = append(items, CompletionItem{Label: name + ":", Kind: 5,
			FilterText: name, Detail: "Named argument: " + valueType, InsertText: name + ": ", SortText: "0-" + name})
	}
	return items
}
