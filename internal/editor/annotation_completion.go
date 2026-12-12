package editor

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

var annotationPrefix = regexp.MustCompile(`@([a-zA-Z_][a-zA-Z0-9_]*)?$`)

var runtimeAnnotations = sync.OnceValue(func() *syntax.Program {
	parsed, err := syntax.Parse(vexascript.RuntimeDeclarations, lexer.Options{})
	if err != nil {
		panic(err)
	}
	return parsed
})

func (d *Document) annotationCompletions(position Position) []CompletionItem {
	offset := byteOffset(d.Source, position)
	match := annotationPrefix.FindStringSubmatch(d.Source[:offset])
	if match == nil {
		return nil
	}
	prefix := match[1]
	program := d.Program
	if program == nil {
		source := d.Source
		if prefix == "" {
			source = source[:offset] + "__vexa_annotation__" + source[offset:]
		}
		program, _ = syntax.Parse(source, d.lexerOptions())
		if program == nil {
			return nil
		}
	}
	byName := make(map[string]*syntax.AnnotationStatement)
	for _, candidate := range []*syntax.Program{runtimeAnnotations(), program} {
		for _, statement := range candidate.Body {
			if exported, ok := statement.(*syntax.Export); ok {
				statement = exported.Declaration
			}
			if annotation, ok := statement.(*syntax.AnnotationStatement); ok && strings.HasPrefix(annotation.Name.Name, prefix) {
				byName[annotation.Name.Name] = annotation
			}
		}
	}
	items := make([]CompletionItem, 0, len(byName))
	for name, annotation := range byName {
		item := CompletionItem{Label: name, Kind: 3, Detail: "Annotation", SortText: "0-" + name, InsertText: name}
		if len(annotation.Parameters) > 0 {
			item.InsertText = name + "($1)"
			item.InsertTextFormat = 2
			item.Command = &CompletionCommand{"Trigger parameter hints", "editor.action.triggerParameterHints"}
		}
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b CompletionItem) int {
		if normalized := cmp.Compare(strings.ToLower(a.Label), strings.ToLower(b.Label)); normalized != 0 {
			return normalized
		}
		return cmp.Compare(b.Label, a.Label)
	})
	return items
}
