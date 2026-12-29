package editor

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var annotationPrefix = regexp.MustCompile(`@([a-zA-Z_][a-zA-Z0-9_]*)?$`)

var runtimeAnnotations = sync.OnceValue(func() *syntax.Program {
	parsed, err := syntax.Parse(vexascript.RuntimeDeclarations, lexer.Options{})
	if err != nil {
		panic(err)
	}
	return parsed
})

func (w Workspace) annotationCompletions(d *Document, position Position) []CompletionItem {
	offset := byteOffset(d.Source, position)
	lineStart := strings.LastIndexByte(d.Source[:offset], '\n') + 1
	match := annotationPrefix.FindStringSubmatch(d.Source[lineStart:offset])
	if match == nil {
		return nil
	}
	prefix := match[1]
	if d.Program == nil {
		source := d.Source
		if prefix == "" {
			source = source[:offset] + "__vexa_annotation__" + source[offset:]
		}
		d = OpenWithImports(d.URI, source, w.openProgram)
		if d.Program == nil {
			return nil
		}
	}
	byName := make(map[string]*syntax.AnnotationStatement)
	for _, candidate := range []*syntax.Program{runtimeAnnotations(), d.Program} {
		for _, annotation := range declaredAnnotations(candidate) {
			if strings.HasPrefix(annotation.Name.Name, prefix) {
				byName[annotation.Name.Name] = annotation
			}
		}
	}
	items := make([]CompletionItem, 0, len(byName))
	for name, annotation := range byName {
		item := CompletionItem{Label: name, Kind: 3, Detail: "Annotation", SortText: "0-" + name, InsertText: name}
		if len(annotation.Parameters) > 0 {
			addCompletionCall(&item)
		}
		items = append(items, item)
	}
	if d.Analysis != nil {
		seen := map[string]bool{}
		for _, scope := range d.Analysis.LexicalBindings(len(utf16.Encode([]rune(d.Source[:offset])))) {
			for _, binding := range scope {
				name := binding.Name.Name
				if !strings.HasPrefix(name, prefix) || byName[name] != nil || seen[name] {
					continue
				}
				seen[name] = true
				factory, available := d.Analysis.DecoratorCompletion(binding)
				if !available {
					continue
				}
				item := CompletionItem{Label: name, Kind: 3, Detail: "Decorator", SortText: "1-" + name, InsertText: name}
				if factory {
					item.Detail = "Decorator factory"
					addCompletionCall(&item)
				}
				items = append(items, item)
			}
		}
	}
	slices.SortFunc(items, func(a, b CompletionItem) int {
		if normalized := cmp.Compare(strings.ToLower(a.Label), strings.ToLower(b.Label)); normalized != 0 {
			return normalized
		}
		return cmp.Compare(b.Label, a.Label)
	})
	return items
}
