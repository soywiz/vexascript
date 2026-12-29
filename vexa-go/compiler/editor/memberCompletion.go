package editor

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (w Workspace) completeMembers(d *Document, position Position) ([]CompletionItem, bool) {
	offset := byteOffset(d.Source, position)
	start := completionPrefixStart(d.Source, offset)
	delimiterWidth := 0
	if start >= 1 && d.Source[start-1] == '.' {
		delimiterWidth = 1
	} else if start >= 2 && d.Source[start-2:start] == "::" {
		delimiterWidth = 2
	}
	if delimiterWidth == 0 {
		return nil, false
	}
	prefix := strings.ToLower(d.Source[start:offset])
	source := d.Source
	propertyStart := Position{position.Line, position.Character - identifierColumns(source[start:offset])}
	propertyEnd := position
	propertyEnd.Character += identifierColumns(source[offset:completionPrefixEnd(source, offset)])
	missingName := start == offset && (d.Program == nil || d.Analysis == nil || propertyEnd == position)
	if missingName || (prefix == "#" && propertyEnd == position) {
		// A lone # is an incomplete private name. Replace it for parsing,
		// then filter the original candidates using the typed prefix.
		const placeholder = "__vexa_completion__"
		edited := Apply(d.Source, Edit{Range: Range{propertyStart, position}, NewText: placeholder})
		d = OpenWithImports(d.URI, edited, w.openProgram)
	}
	results := make([]CompletionItem, 0)
	if d.Program == nil || d.Analysis == nil {
		return results, true
	}
	var receiver syntax.Node
	syntax.Walk(d.Program, func(node syntax.Node) {
		member, ok := node.(*syntax.Member)
		if ok && !member.Computed && LSPRange(member.Property).Start == propertyStart {
			receiver = member.Object
		} else if reference, ok := node.(*syntax.PropertyReference); ok && LSPRange(reference.Property).Start == propertyStart {
			receiver = reference.Object
		}
	})
	bracketAccess := func(item *CompletionItem, key string) {
		item.TextEdit = &Edit{Range: Range{propertyStart, propertyEnd}, NewText: key}
		if start < 2 || source[start-2] != '?' {
			dot := Position{propertyStart.Line, propertyStart.Character - 1}
			item.AdditionalTextEdits = []Edit{{Range: Range{dot, propertyStart}, NewText: ""}}
		}
	}
	seen := make(map[string]bool)
	add := func(item CompletionItem) {
		if !seen[item.Label] && strings.HasPrefix(strings.ToLower(item.Label), prefix) {
			if delimiterWidth == 1 && (start < 2 || source[start-2] != '.') &&
				strings.HasPrefix(item.Label, "[Symbol.") && symbolMemberLabel.MatchString(item.Label) {
				bracketAccess(&item, item.Label)
			} else if item.TextEdit == nil && needsIdentifierEdit(item.Label) {
				// Client word boundaries may split #private, $ or Unicode identifiers.
				text := item.InsertText
				if text == "" {
					text = item.Label
				}
				item.TextEdit = &Edit{Range: Range{propertyStart, propertyEnd}, NewText: text}
			}
			results = append(results, item)
			seen[item.Label] = true
		}
	}
	if receiver == nil {
		if delimiterWidth == 1 {
			path := completionNamespacePath(d.Source[:start-1])
			for _, member := range d.Analysis.CompletionTypeNamespace(path, start) {
				if member.Kind == "type" {
					add(CompletionItem{Label: member.Name, Kind: 5, Detail: "Type alias property: " + member.Name, SortText: "2-" + member.Name})
				}
			}
		}
		return results, true
	}
	if members := d.Analysis.CompletionNamespaceMembers(receiver); members != nil {
		for _, member := range members {
			if member.Kind != "type" {
				add(namespaceCompletionItem(member))
			}
		}
		return results, true
	}
	if enumeration := d.Analysis.CompletionEnum(receiver); enumeration != nil {
		for _, member := range enumeration.Members {
			name := member.Name.Name
			add(CompletionItem{Label: name, Kind: 20, Detail: "Enum member: " + enumeration.Name.Name, SortText: "2-" + name})
		}
		return results, true
	}
	var extensions []CompletionItem
	accept := d.Analysis.ExtensionFilter(receiver)
	for _, member := range d.Analysis.ExtensionMembers(accept) {
		extensions = append(extensions, extensionCompletionItem(member))
	}
	extensions = append(extensions, w.extensionAutoImportCompletions(d, accept, prefix, extensions)...)
	slices.SortStableFunc(extensions, func(left, right CompletionItem) int {
		return strings.Compare(strings.ToLower(left.Label), strings.ToLower(right.Label))
	})
	for _, item := range extensions {
		add(item)
	}
	for _, member := range d.Analysis.ClassMembers(receiver) {
		item := classCompletionItem(member)
		if member.Operator != "" && delimiterWidth == 1 {
			dot := Position{propertyStart.Line, propertyStart.Character - 1}
			item.FilterText = item.Label
			item.TextEdit = &Edit{Range: Range{propertyStart, position}, NewText: " " + member.Operator + " "}
			item.AdditionalTextEdits = []Edit{{Range: Range{dot, propertyStart}, NewText: ""}}
		}
		add(item)
	}
	for _, member := range d.Analysis.RuntimeMembers(receiver) {
		add(runtimeCompletionItem(member))
	}
	valueType := d.Analysis.TextualType(receiver)
	members, isInterface := d.Analysis.RecordCompletionMembers(receiver)
	for _, member := range members {
		item := runtimeCompletionItem(member)
		if member.Computed && delimiterWidth == 1 && !strings.HasPrefix(item.Label, "[") {
			key, _ := json.Marshal(item.Label)
			bracketAccess(&item, "["+string(key)+"]")
		}
		if !isInterface {
			item.Detail = strings.Replace(item.Detail, "Interface", "Type alias", 1)
		}
		add(item)
	}
	if len(results) == 0 && (valueType == "" || valueType == "any" || valueType == "unknown") {
		return nil, false
	}
	return results, true
}
