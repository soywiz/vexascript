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

func (symbol symbolCompletion) receiverPriority() int {
	if symbol.Label == "this" {
		return 2
	}
	if symbol.implicitReceiver {
		return 0
	}
	return 1
}

func (w Workspace) visibleCompletions(d *Document, position Position, prefix string, offset int, items []CompletionItem) []CompletionItem {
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
		ranked := make([]rankedCompletion, 0)
		for _, symbol := range d.lexicalCompletions(offset) {
			if !seen[symbol.Label] {
				seen[symbol.Label] = true
				ranked = append(ranked, rankedCompletion{symbol, prefixRelevance(symbol.Label, prefix), completionRelevance(symbol.Type, expected), len(ranked)})
			}
		}
		slices.SortFunc(ranked, func(a, b rankedCompletion) int {
			if a.prefix != b.prefix {
				return cmp.Compare(a.prefix, b.prefix)
			}
			if a.relevance != b.relevance {
				return cmp.Compare(b.relevance, a.relevance)
			}
			if order := cmp.Compare(a.receiverPriority(), b.receiverPriority()); order != 0 {
				return order
			}
			return cmp.Compare(a.distance, b.distance)
		})
		for i, symbol := range ranked {
			item := symbol.CompletionItem
			item.SortText = fmt.Sprintf("1-%d-%d-%04d-%04d-%s", symbol.prefix, symbol.relevance, symbol.distance, i, item.Label)
			if item.Kind == 3 && item.Label != "" && symbolPrefix.FindString(item.Label) == item.Label {
				addCompletionCall(&item)
			}
			items = append(items, item)
		}
		items = append(items, w.autoImportCompletions(d, prefix, seen)...)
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

func (w Workspace) autoImportCompletions(doc *Document, prefix string, visible map[string]bool) []CompletionItem {
	path, ok := FilePath(doc.URI)
	if !ok || prefix == "" {
		return nil
	}
	imported, paths := doc.importedNamesAndPaths()
	candidates := w.importCandidates(path, paths, func(name string) bool {
		return strings.HasPrefix(name, prefix) && !visible[name] && !imported[name]
	})
	names := make([]string, 0, len(candidates))
	for name := range candidates {
		names = append(names, name)
	}
	slices.Sort(names)
	var items []CompletionItem
	for _, name := range names {
		for _, candidate := range candidates[name] {
			item := CompletionItem{
				Label: name, Kind: 6, Detail: "Auto import from " + candidate.path,
				SortText: "8-" + name, AdditionalTextEdits: []Edit{doc.importEdit(candidate)},
			}
			switch candidate.kind {
			case 5:
				item.Kind = 7
			case 11:
				item.Kind = 8
			case 12:
				item.Kind = 3
				addCompletionCall(&item)
			}
			items = append(items, item)
		}
	}
	return items
}

func (d *Document) bindingCompletion(binding analysis.Binding) symbolCompletion {
	name, kind, valueType := binding.Name.Name, binding.Kind, binding.Type
	implicitReceiver := binding.ImplicitReceiver()
	itemKind := 6
	var documentation string
	switch declaration := binding.Declaration.(type) {
	case *syntax.Function:
		if implicitReceiver {
			kind = "method"
		}
		if declaration.ReturnType == nil && valueType == "any" {
			valueType = "unknown"
		}
		labels := d.parameterLabels(declaration.Parameters)
		for i, label := range labels {
			if name, ok := declaration.Parameters[i].Name.(*syntax.Identifier); ok {
				if parameter := d.Analysis.Bindings[name]; parameter != nil && declaration.Parameters[i].TypeAnnotation != nil {
					labels[i] = name.Name + ": " + parameter.CompletionParameterType()
				}
			}
			if declaration.Parameters[i].TypeAnnotation == nil && strings.HasSuffix(label, ": any") {
				labels[i] = strings.TrimSuffix(label, "any") + "unknown"
			}
		}
		valueType = "(" + strings.Join(labels, ", ") + ") => " + valueType
		itemKind = 3
		documentation = readDocumentation(declaration.Comments)
	case *syntax.Method:
		if declaration.Accessor == "" {
			kind = "method"
			valueType = "(" + strings.Join(d.parameterLabels(declaration.Parameters), ", ") + ") => " + completionType(valueType)
			itemKind = 3
		} else {
			kind = "variable"
		}
	case *syntax.InterfaceMethod:
		kind, itemKind = "method", 3
		valueType = "(" + strings.Join(d.parameterLabels(declaration.Parameters), ", ") + ") => " + completionType(valueType)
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
			valueType = "(" + strings.Join(signature.Parameters, ", ") + ") => " + signature.ReturnType
			documentation = readDocumentation(signature.Comments)
		} else {
			kind = "variable"
			if annotation := binding.ImportedNamespaceType(); annotation != "" {
				valueType = annotation
			}
		}
	default:
		if kind != "parameter" && kind != "method" {
			kind = "variable"
		}
	}
	return symbolCompletion{
		implicitReceiver: implicitReceiver,
		CompletionItem:   CompletionItem{Label: name, Kind: itemKind, Detail: "In-scope " + kind + ": " + valueType, Documentation: documentation},
		Type:             valueType,
	}
}

func prefixRelevance(label, prefix string) int {
	switch {
	case strings.HasPrefix(label, prefix):
		return 0
	case strings.HasPrefix(strings.ToLower(label), strings.ToLower(prefix)):
		return 1
	default:
		return 2
	}
}

func completionRelevance(actual, expected string) int {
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

func (w Workspace) argumentCompletions(d *Document, position Position) ([]CompletionItem, string) {
	call, binding := d.callAt(position)
	var labels []string
	var arguments []syntax.Node
	if constructor := d.constructorAt(position); constructor != nil &&
		(call == nil || constructor.Range.Start.Offset > call.Range.Start.Offset) {
		arguments = constructor.Args
		if class := w.resolveConstructor(d, constructor.Callee); class != nil {
			labels = constructorParameterLabels(class)
		} else if signature := d.Analysis.RuntimeConstructorSignature(constructor.Callee); signature != nil {
			labels = signature.Parameters
		}
	} else if base, name := d.baseConstructorAt(position); base != nil && call == nil {
		arguments = base.ExtendsArguments
		hierarchy := newMethodHierarchy(w, d)
		if owner := hierarchy.resolveType(hierarchy.path, name, false); owner != nil {
			class := hierarchy.document(owner.path).classDeclarations()[owner.name]
			if class != nil {
				labels = constructorParameterLabels(class)
			}
		}
	} else if call != nil {
		arguments = call.Args
		if binding != nil {
			switch declaration := binding.Declaration.(type) {
			case *syntax.Function:
				labels = d.signatureParameterLabels(declaration.Parameters)
			case *syntax.Method:
				labels = d.signatureParameterLabels(declaration.Parameters)
			case *syntax.Class:
				labels = constructorParameterLabels(declaration)
			}
		}
	}
	if len(labels) == 0 {
		return nil, ""
	}
	active := d.activeArgument(arguments, position)
	items := make([]CompletionItem, 0, len(labels))
	var expected string
	for i, label := range labels {
		name, valueType, typed := strings.Cut(label, ": ")
		name = strings.TrimSuffix(name, "?")
		if !typed || name == "" || symbolPrefix.FindString(name) != name {
			continue
		}
		if i == active && i < len(arguments) && LSPRange(arguments[i]).contains(position) {
			expected = valueType
		}
		items = append(items, CompletionItem{Label: name + ":", Kind: 5,
			FilterText: name, Detail: "Named argument: " + valueType, InsertText: name + ": ", SortText: "0-" + name})
	}
	return items, expected
}
