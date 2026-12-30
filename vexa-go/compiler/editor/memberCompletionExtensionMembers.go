package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) buildExtensionMemberCompletionItems(d *Document, receiver syntax.Node, prefix string) []CompletionItem {
	var extensions []CompletionItem
	accept := d.Analysis.ExtensionFilter(receiver)
	for _, member := range d.Analysis.ExtensionMembers(accept) {
		extensions = append(extensions, extensionCompletionItem(member))
	}
	extensions = append(extensions, w.extensionAutoImportCompletions(d, accept, prefix, extensions)...)
	slices.SortStableFunc(extensions, func(left, right CompletionItem) int {
		return strings.Compare(strings.ToLower(left.Label), strings.ToLower(right.Label))
	})
	return extensions
}
