package editor

import (
	"cmp"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type symbolCompletion struct {
	CompletionItem
	Type             string `json:"type"`
	implicitReceiver bool
}

var symbolPrefix = regexp.MustCompile(`[A-Za-z_][A-Za-z0-9_]*$`)

var standardCompletionSymbols = sync.OnceValue(func() []symbolCompletion {
	var symbols []symbolCompletion
	if err := json.Unmarshal(vexascript.StandardCompletionSymbols, &symbols); err != nil {
		panic(err)
	}
	return symbols
})

type rankedCompletion struct {
	symbolCompletion
	prefix    int
	relevance int
	distance  int
}

func (symbol symbolCompletion) symbolReceiverPriority() int {
	if symbol.Label == "this" {
		return 2
	}
	if symbol.implicitReceiver {
		return 0
	}
	return 1
}

func (w Workspace) buildVisibleSymbolCompletionItems(d *Document, position Position, prefix string, offset int, items []CompletionItem) []CompletionItem {
	arguments, expected := w.argumentCompletions(d, position)
	seen := make(map[string]bool)
	for _, item := range items {
		seen[item.Label] = true
	}
	for _, item := range arguments {
		if !seen[item.Label] {
			items = append(items, item)
			seen[item.Label] = true
		}
	}
	if binding, id := d.bindingAt(position); binding == nil || binding.Name != id {
		ranked := d.rankVisibleSymbols(prefix, expected, offset, seen)
		for i, symbol := range ranked {
			item := symbol.CompletionItem
			if symbol.symbolReceiverPriority() == 0 {
				item.SortText = fmt.Sprintf("1-%d-%d-0-%s", symbol.prefix, symbol.relevance, item.Label)
			} else {
				item.SortText = fmt.Sprintf("1-%d-%d-%04d-%04d-%s", symbol.prefix, symbol.relevance, symbol.distance, i, item.Label)
			}
			if item.Kind == 3 && item.Label != "" && symbolPrefix.FindString(item.Label) == item.Label {
				addCompletionCall(&item)
			}
			items = append(items, item)
		}
		items = append(items, w.buildAutoImportCompletionItems(d, prefix, seen)...)
	}
	return appendRankedKeywords(items, seen)
}

func appendRankedKeywords(items []CompletionItem, seen map[string]bool) []CompletionItem {
	for i, keyword := range keywordCompletions() {
		if !seen[keyword.Label] {
			keyword.SortText = fmt.Sprintf("9-%04d-%s", i, keyword.Label)
			items = append(items, keyword)
		}
	}
	return items
}

func (d *Document) lexicalCompletions(offset int) []symbolCompletion {
	lexical := d.Analysis.LexicalBindings(len(utf16.Encode([]rune(d.Source[:offset]))))
	var symbols []symbolCompletion
	for i, level := range lexical {
		if i == len(lexical)-1 {
			locals := make(map[string]analysis.Binding, len(level))
			for _, binding := range level {
				locals[binding.Name.Name] = binding
			}
			for _, symbol := range standardCompletionSymbols() {
				if binding, found := locals[symbol.Label]; found {
					symbol = d.bindingCompletion(binding)
				}
				symbols = append(symbols, symbol)
			}
		}
		for _, binding := range level {
			symbols = append(symbols, d.bindingCompletion(binding))
		}
	}
	return symbols
}

func (d *Document) bindingCompletion(binding analysis.Binding) symbolCompletion {
	name, kind, valueType := binding.Name.Name, binding.Kind, binding.Type
	implicitReceiver := binding.ImplicitReceiver()
	itemKind := 6
	var documentation string
	method := func() {
		kind, itemKind = "method", 3
		valueType = binding.MethodCompletionType(completionType(valueType))
	}
	switch declaration := binding.Declaration.(type) {
	case *syntax.Function:
		documentation = readDocumentation(declaration.Comments)
		if implicitReceiver {
			method()
			break
		}
		if declaration.ReturnType == nil && valueType == "any" {
			valueType = "unknown"
		}
		valueType = formatFunctionTypeLabel(d.parameterLabels(declaration.Parameters, completionParameters), valueType)
		itemKind = 3
	case *syntax.Method:
		if declaration.Accessor == "" {
			method()
		} else {
			kind = "variable"
		}
	case *syntax.InterfaceMethod:
		method()
	case *syntax.Parameter:
		if declaration.TypeAnnotation != nil {
			valueType = binding.CompletionParameterType()
		}
		if declaration.TypeAnnotation == nil && valueType == "any" {
			valueType = "unknown"
		}
		if strings.Contains(valueType, ") => ") {
			itemKind = 3
		}
	case *syntax.Class:
		itemKind = 7
		documentation = readDocumentation(declaration.Comments)
	case *syntax.TypeAlias, *syntax.Interface:
		itemKind = 7
	case *syntax.Variable:
		kind = "variable"
		if declaration.TypeAnnotation == nil && valueType == "any" {
			valueType = "unknown"
		}
		if declaration.TypeAnnotation != nil && valueType == declaration.TypeAnnotation.Name &&
			symbolPrefix.FindString(valueType) == valueType && !binding.HasTypeName(valueType) &&
			!slices.ContainsFunc(standardCompletionSymbols(), func(symbol symbolCompletion) bool { return symbol.Label == valueType }) {
			valueType = "unknown"
		}
	case *syntax.Import:
		if signature := binding.ImportedFunctionSignature(); signature != nil {
			kind, itemKind = "function", 3
			valueType = formatFunctionTypeLabel(signature.Parameters, signature.ReturnType)
			documentation = readDocumentation(signature.Comments)
		} else {
			kind = "variable"
			if annotation := binding.ImportedNamespaceType(); annotation != "" {
				valueType = annotation
			}
		}
	default:
		if signature := binding.ImplicitCallableSignature(); signature != nil {
			kind, itemKind = "method", 3
			valueType = formatFunctionTypeLabel(signature.Parameters, signature.ReturnType)
		} else if kind != "parameter" && kind != "method" {
			kind = "variable"
		}
	}
	if implicitReceiver && kind == "method" {
		valueType = formatMethodLabel(valueType)
	}
	return symbolCompletion{
		implicitReceiver: implicitReceiver,
		CompletionItem:   CompletionItem{Label: name, Kind: itemKind, Detail: "In-scope " + kind + ": " + valueType, Documentation: documentation},
		Type:             valueType,
	}
}

func symbolPrefixPriority(label, prefix string) int {
	switch {
	case strings.HasPrefix(label, prefix):
		return 0
	case strings.HasPrefix(strings.ToLower(label), strings.ToLower(prefix)):
		return 1
	default:
		return 2
	}
}

func symbolTypeRelevance(actual, expected string) int {
	if expected == "" || expected == "unknown" {
		return 0
	}
	if actual == expected {
		return 2
	}
	if actual == "int" && expected == "number" || actual == "long" && expected == "bigint" ||
		expected == "numeric" && slices.Contains([]string{"int", "number", "long", "bigint"}, actual) {
		return 1
	}
	return 0
}

func (d *Document) rankVisibleSymbols(prefix, expected string, offset int, seen map[string]bool) []rankedCompletion {
	ranked := make([]rankedCompletion, 0)
	for _, symbol := range d.lexicalCompletions(offset) {
		if !seen[symbol.Label] {
			seen[symbol.Label] = true
			ranked = append(ranked, rankedCompletion{symbol, symbolPrefixPriority(symbol.Label, prefix), symbolTypeRelevance(symbol.Type, expected), len(ranked)})
		}
	}
	slices.SortFunc(ranked, func(a, b rankedCompletion) int {
		if a.prefix != b.prefix {
			return cmp.Compare(a.prefix, b.prefix)
		}
		if a.relevance != b.relevance {
			return cmp.Compare(b.relevance, a.relevance)
		}
		if order := cmp.Compare(a.symbolReceiverPriority(), b.symbolReceiverPriority()); order != 0 {
			return order
		}
		// Members of one receiver have the same lexical distance.
		if a.symbolReceiverPriority() == 0 {
			return cmp.Compare(a.Label, b.Label)
		}
		return cmp.Compare(a.distance, b.distance)
	})
	return ranked
}
