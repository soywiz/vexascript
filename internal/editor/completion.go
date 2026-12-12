package editor

import (
	"encoding/json"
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
	if items := d.annotationCompletions(position); items != nil {
		return items
	}
	items := d.CompleteMembers(position)
	if len(items) == 0 && d.Program == nil {
		return keywordCompletions()
	}
	offset := byteOffset(d.Source, position)
	start := completionPrefixStart(d.Source, offset)
	if len(items) > 0 || start > 0 && d.Source[start-1] == '.' || trigger == "," || trigger == " " {
		return items
	}
	literalItems, quoted := d.literalCompletions(position)
	if quoted && len(literalItems) != 0 {
		return literalItems
	}
	return w.visibleCompletions(d, position, symbolPrefix.FindString(d.Source[start:offset]), offset, literalItems)
}

func (d *Document) CompleteMembers(position Position) []CompletionItem {
	results := make([]CompletionItem, 0)
	if d == nil {
		return results
	}
	offset := byteOffset(d.Source, position)
	start := completionPrefixStart(d.Source, offset)
	if start == 0 || d.Source[start-1] != '.' {
		return results
	}
	prefix := strings.ToLower(d.Source[start:offset])
	propertyStart := Position{position.Line, position.Character - len(prefix)}
	if start == offset {
		// Complete the unfinished member without altering the open document.
		const placeholder = "__vexa_completion__"
		edited := Apply(d.Source, Edit{Range: Range{position, position}, NewText: placeholder})
		d = Open(d.URI, edited)
	}
	if d.Program == nil || d.Analysis == nil {
		return results
	}
	var receiver syntax.Node
	syntax.Walk(d.Program, func(node syntax.Node) {
		member, ok := node.(*syntax.Member)
		if ok && !member.Computed && LSPRange(member.Property).Start == propertyStart {
			receiver = member.Object
		}
	})
	if receiver == nil {
		return results
	}
	for _, member := range d.Analysis.ClassMembers(receiver) {
		if strings.HasPrefix(strings.ToLower(member.Name), prefix) {
			results = append(results, classCompletionItem(member))
		}
	}
	return results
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
	if member.Binding == nil {
		item.Detail = "Class property: Function"
		return item
	}
	if method, ok := member.Binding.Declaration.(*syntax.Method); ok && method.Accessor == "" {
		parameters := make([]string, 0, len(method.Parameters))
		for _, parameter := range method.Parameters {
			for _, name := range syntax.BindingIdentifiers(parameter.Name) {
				typeName := "unknown"
				if parameter.TypeAnnotation != nil {
					typeName = parameter.TypeAnnotation.Name
				}
				parameters = append(parameters, name.Name+": "+typeName)
			}
		}
		item.Kind = 2
		item.Detail = "Class method: (" + strings.Join(parameters, ", ") + ") => " + completionType(member.Binding.Type)
		item.InsertText = member.Name + "($1)"
		item.InsertTextFormat = 2
		item.Command = &CompletionCommand{"Trigger parameter hints", "editor.action.triggerParameterHints"}
		return item
	}
	item.Detail = "Class property: " + completionType(member.Binding.Type)
	return item
}

func completionType(value string) string {
	if value == "" || value == "any" {
		return "unknown"
	}
	return value
}
