package editor

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

type CompletionItem struct {
	Label               string             `json:"label"`
	Kind                int                `json:"kind"`
	Detail              string             `json:"detail"`
	SortText            string             `json:"sortText,omitempty"`
	FilterText          string             `json:"filterText,omitempty"`
	InsertText          string             `json:"insertText,omitempty"`
	InsertTextFormat    int                `json:"insertTextFormat,omitempty"`
	Command             *CompletionCommand `json:"command,omitempty"`
	TextEdit            *Edit              `json:"textEdit,omitempty"`
	Documentation       string             `json:"documentation,omitempty"`
	AdditionalTextEdits []Edit             `json:"additionalTextEdits,omitempty"`
}

type CompletionCommand struct {
	Title   string `json:"title"`
	Command string `json:"command"`
}

var keywordCompletions = sync.OnceValue(func() []CompletionItem {
	var items []CompletionItem
	if err := json.Unmarshal(vexascript.KeywordCompletions, &items); err != nil {
		panic(err)
	}
	for i := range items {
		items[i].Kind = 14
	}
	return items
})

var incompleteFunctionName = regexp.MustCompile(`(?:^|[ \t])(?:fn|func|fun|function)[ \t]+[A-Za-z_$][A-Za-z0-9_$]*$`)

func (w Workspace) Completions(d *Document, position Position, trigger string) []CompletionItem {
	if d == nil {
		return keywordCompletions()
	}
	if items := d.jsxCompletions(position); items != nil {
		if trigger == " " {
			return []CompletionItem{}
		}
		return items
	}
	if trigger != " " {
		if items := w.jsxOpeningTagCompletions(d, position); items != nil {
			return items
		}
	}
	if items := d.jsxAttributeCompletions(position); items != nil {
		return items
	}
	if items := w.annotationCompletions(d, position); items != nil {
		return items
	}
	if members, handled := w.completeMembers(d, position); handled {
		return members
	}
	offset := byteOffset(d.Source, position)
	if literals := w.objectCompletions(d, position, offset); literals != nil {
		return literals
	}
	if trigger == "," || trigger == " " {
		return []CompletionItem{}
	}
	start := completionPrefixStart(d.Source, offset)
	prefix := symbolPrefix.FindString(d.Source[start:offset])
	if d.Program == nil {
		line := d.Source[byteOffset(d.Source, Position{Line: position.Line}):offset]
		if incompleteFunctionName.MatchString(line) {
			return appendRankedKeywords(nil, nil)
		}
		if prefix == "" {
			return keywordCompletions()
		}
		edited := d.Source[:start] + "__vexa_completion__" + d.Source[offset:]
		d = OpenWithImports(d.URI, edited, w.openProgram)
		if d.Program == nil {
			return keywordCompletions()
		}
	}
	literalItems, quoted := d.literalCompletions(position)
	if quoted && len(literalItems) != 0 {
		return literalItems
	}
	return w.visibleCompletions(d, position, prefix, offset, literalItems)
}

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
	propertyStart := Position{position.Line, position.Character - len(prefix)}
	if start == offset && (d.Program == nil || d.Analysis == nil || offset == len(d.Source) || !identifierPart(d.Source[offset])) {
		// Only a missing member needs recovery. At the start of an existing
		// identifier the document already contains the receiver and its type.
		const placeholder = "__vexa_completion__"
		edited := Apply(d.Source, Edit{Range: Range{position, position}, NewText: placeholder})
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
	seen := make(map[string]bool)
	add := func(item CompletionItem) {
		if !seen[item.Label] && strings.HasPrefix(strings.ToLower(item.Label), prefix) {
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
	for _, member := range d.Analysis.ExtensionMembers(receiver) {
		extensions = append(extensions, extensionCompletionItem(member))
	}
	extensions = append(extensions, w.extensionAutoImportCompletions(d, receiver, prefix, extensions)...)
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
			end := position
			for i := offset; i < len(source) && identifierPart(source[i]); i++ {
				end.Character++
			}
			item.TextEdit = &Edit{Range: Range{propertyStart, end}, NewText: "[" + string(key) + "]"}
			if start < 2 || source[start-2] != '?' {
				dot := Position{propertyStart.Line, propertyStart.Character - 1}
				item.AdditionalTextEdits = []Edit{{Range: Range{dot, propertyStart}, NewText: ""}}
			}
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

func completionNamespacePath(text string) string {
	start := len(text)
	for start > 0 && (identifierPart(text[start-1]) || text[start-1] == '.') {
		start--
	}
	return text[start:]
}

func namespaceCompletionItem(member analysis.NamespaceMember) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 6, Detail: "Namespace " + member.Kind}
	switch member.Kind {
	case "function":
		item.Kind = 3
		addCompletionCall(&item)
	case "class":
		item.Kind = 7
	case "namespace":
		item.Kind, item.Detail = 9, "Namespace"
	}
	return item
}

func extensionCompletionItem(member analysis.Extension) CompletionItem {
	item := CompletionItem{Label: member.Name, Kind: 10, Detail: "Extension property: " + member.Receiver, SortText: "3-" + member.Name}
	if !member.Getter && member.Setter == "" {
		item.Kind = 2
		item.Detail = "Extension method: " + member.Receiver
		addCompletionCall(&item)
	}
	return item
}

func (w Workspace) extensionAutoImportCompletions(d *Document, receiver syntax.Node, prefix string, scope []CompletionItem) []CompletionItem {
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
		for _, extension := range analysis.ExtensionDeclarations(module.Program) {
			name := extension.Name
			if imported[name] || !strings.HasPrefix(strings.ToLower(name), prefix) || !d.Analysis.OffersExtension(receiver, extension) {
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

func addCompletionCall(item *CompletionItem) {
	item.InsertText = item.Label + "($1)"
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

func completionPrefixStart(source string, offset int) int {
	start := offset
	for start > 0 && identifierPart(source[start-1]) {
		start--
	}
	return start
}

func identifierPart(character byte) bool {
	return character == '_' || character == '$' || character >= 'A' && character <= 'Z' ||
		character >= 'a' && character <= 'z' || character >= '0' && character <= '9'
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
