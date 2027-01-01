package editor

import (
	"encoding/json"
	"regexp"
	"sync"

	"github.com/soywiz/vexascript"
)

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

// The parser may retain valid neighbours but skip the statement containing
// the cursor. Only repair the source if the current statement is missing.
func (d *Document) needsCompletionRecovery(position Position) bool {
	if d.Program == nil {
		return true
	}
	if len(d.Program.RecoveredErrors) == 0 {
		return false
	}
	for _, statement := range d.Program.Body {
		if LSPRange(statement).contains(position) {
			return false
		}
	}
	return true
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
	if members, handled := w.buildMemberAccessCompletions(d, position); handled {
		if session != nil && len(members) > 0 && trigger != " " {
			session.remember(d, position, members)
		}
		return members
	}
	offset := byteOffset(d.Source, position)
	if literals := w.buildContextualObjectLiteralCompletionItems(d, position, offset); literals != nil {
		return literals
	}
	if trigger == "," || trigger == " " {
		return []CompletionItem{}
	}
	start := completionPrefixStart(d.Source, offset)
	prefix := symbolPrefix.FindString(d.Source[start:offset])
	if d.needsCompletionRecovery(position) {
		line := d.Source[byteOffset(d.Source, Position{Line: position.Line}):offset]
		if incompleteFunctionName.MatchString(line) {
			return appendRankedKeywords(nil, nil)
		}
		if prefix == "" {
			return keywordCompletions()
		}
		edited := d.Source[:start] + "__vexa_completion__" + d.Source[offset:]
		d = OpenWithImports(d.URI, edited, w.openProgram)
		if d.needsCompletionRecovery(position) {
			return keywordCompletions()
		}
	}
	literalItems, quoted := d.buildLiteralCompletionItems(position)
	if quoted {
		return literalItems
	}
	return w.buildVisibleSymbolCompletionItems(d, position, prefix, offset, literalItems)
}
