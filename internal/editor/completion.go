package editor

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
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

var symbolMemberLabel = regexp.MustCompile(`^\[Symbol\.[A-Za-z_$][\w$]*\]$`)
var incompleteFunctionName = regexp.MustCompile(`(?:^|[ \t])(?:fn|func|fun|function)[ \t]+[A-Za-z_$][A-Za-z0-9_$]*$`)

func (w Workspace) Completions(d *Document, position Position, trigger string) []CompletionItem {
	return w.CompletionsWithSession(d, position, trigger, nil)
}

func (w Workspace) CompletionsWithSession(d *Document, position Position, trigger string, session *MemberSession) []CompletionItem {
	session.Clear()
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
		if session != nil && len(members) > 0 && trigger != " " {
			session.remember(d, position, members)
		}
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

// MemberSession retains one list for clients that report workspace changes.
// Only the identifier under the cursor may change. The receiver, imports,
// other call arguments and the text after the identifier must all match.
type MemberSession struct {
	uri, before, after, prefix string
	start                      Position
	items                      []CompletionItem
}

func (session *MemberSession) Clear() {
	if session != nil {
		*session = MemberSession{}
	}
}

func (session *MemberSession) remember(d *Document, position Position, items []CompletionItem) {
	offset := byteOffset(d.Source, position)
	start := completionPrefixStart(d.Source, offset)
	end := completionPrefixEnd(d.Source, offset)
	session.uri, session.before, session.after = d.URI, d.Source[:start], d.Source[end:]
	session.prefix = strings.ToLower(d.Source[start:offset])
	session.start = Position{position.Line, position.Character - identifierColumns(d.Source[start:offset])}
	session.items = items
}

func (session *MemberSession) Matches(uri, source string) bool {
	if session == nil || session.uri != uri || len(session.items) == 0 ||
		len(source) < len(session.before)+len(session.after) ||
		!strings.HasPrefix(source, session.before) || !strings.HasSuffix(source, session.after) {
		return false
	}
	end := len(source) - len(session.after)
	return completionPrefixStart(source, end) == len(session.before)
}

// Filter returns copies so an edit for a quoted key always replaces the
// full current identifier, including the suffix beyond the cursor.
func (session *MemberSession) Filter(d *Document, cursor Position) ([]CompletionItem, bool) {
	if d == nil || !session.Matches(d.URI, d.Source) || cursor.Line != session.start.Line {
		return nil, false
	}
	identifier := d.Source[len(session.before) : len(d.Source)-len(session.after)]
	count := cursor.Character - session.start.Character
	size := identifierColumns(identifier)
	if count < 0 || count > size {
		return nil, false
	}
	prefix := strings.ToLower(identifier[:byteOffset(identifier, Position{0, count})])
	if !strings.HasPrefix(prefix, session.prefix) {
		return nil, false
	}
	items := make([]CompletionItem, 0, len(session.items))
	for _, item := range session.items {
		if !strings.HasPrefix(strings.ToLower(item.Label), prefix) {
			continue
		}
		if item.TextEdit != nil {
			edit := *item.TextEdit
			edit.Range.End.Character = session.start.Character + size
			item.TextEdit = &edit
		}
		items = append(items, item)
	}
	return items, true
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
		for _, extension := range analysis.ExtensionDeclarations(module.Program) {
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

func completionPrefixStart(source string, offset int) int {
	for offset > 0 {
		r, size := utf8.DecodeLastRuneInString(source[:offset])
		if !lexer.IsIdentifierPart(int(r)) {
			break
		}
		offset -= size
	}
	if offset > 1 && source[offset-1] == '#' && source[offset-2] == '.' {
		offset--
	}
	return offset
}

func completionPrefixEnd(source string, offset int) int {
	if offset > 0 && offset < len(source) && source[offset-1] == '.' && source[offset] == '#' {
		offset++
	}
	for offset < len(source) {
		r, size := utf8.DecodeRuneInString(source[offset:])
		if !lexer.IsIdentifierPart(int(r)) {
			break
		}
		offset += size
	}
	return offset
}

func identifierColumns(text string) int {
	n := 0
	for _, r := range text {
		n += utf16.RuneLen(r)
	}
	return n
}

func needsIdentifierEdit(label string) bool {
	label, special := strings.CutPrefix(label, "#")
	for _, r := range label {
		if !lexer.IsIdentifierPart(int(r)) {
			return false
		}
		special = special || r == '$' || r >= utf8.RuneSelf
	}
	return special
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
