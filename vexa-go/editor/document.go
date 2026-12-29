// Package editor provides shared document features to the LSP and MCP servers.
package editor

import (
	"cmp"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/analysis"
	"github.com/soywiz/vexascript/vexa-go/formatting"
	"github.com/soywiz/vexascript/vexa-go/lexer"
	"github.com/soywiz/vexascript/vexa-go/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/syntax"
)

type Position struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

type Location struct {
	URI   string `json:"uri"`
	Range Range  `json:"range"`
}

type DocumentSymbol struct {
	Name           string            `json:"name"`
	Kind           int               `json:"kind"`
	Range          Range             `json:"range"`
	SelectionRange Range             `json:"selectionRange"`
	Children       *[]DocumentSymbol `json:"children,omitempty"`
}

type WorkspaceSymbol struct {
	Name          string   `json:"name"`
	Kind          int      `json:"kind"`
	Location      Location `json:"location"`
	ContainerName string   `json:"containerName,omitempty"`
}

type Edit struct {
	Range   Range  `json:"range"`
	NewText string `json:"newText"`
}

type WorkspaceEdit struct {
	Changes map[string][]Edit `json:"changes"`
	Order   []string          `json:"-"`
}

type Document struct {
	URI                    string
	Source                 string
	Program                *syntax.Program
	Analysis               *analysis.Result
	ParseError             error
	contextualFieldLookups atomic.Uint64
}

func Open(uri, source string) *Document {
	return OpenWithImports(uri, source, nil)
}

// ParseDocument keeps the current syntax available to importers while the
// language server defers type checking during a member completion session.
func ParseDocument(uri, source string) *Document {
	doc := &Document{URI: uri, Source: source}
	options := doc.lexerOptions()
	doc.Program, doc.ParseError = syntax.Parse(source, options)
	if _, ok := doc.ParseError.(*syntax.Error); ok {
		if recovered, err := syntax.ParseForEditor(source, options); err == nil && len(recovered.RecoveredErrors) > 0 {
			doc.Program, doc.ParseError = recovered, nil
		}
	}
	return doc
}

func OpenWithImports(uri, source string, openProgram func(string) (*syntax.Program, bool)) *Document {
	doc := ParseDocument(uri, source)
	doc.AnalyzeWithDeclarations(nil, openProgram)
	return doc
}

func (doc *Document) AnalyzeWithDeclarations(declarations *modulegraph.EditorDeclarations, openProgram func(string) (*syntax.Program, bool)) {
	if doc.Program != nil {
		var options analysis.Options
		if path, ok := FilePath(doc.URI); ok {
			options = declarations.Options(path, doc.Program, openProgram)
		}
		options.TrackScopes = true
		doc.Analysis = analysis.Analyze(doc.Program, options)
	}
}

func (d *Document) lexerOptions() lexer.Options {
	path, _ := FilePath(d.URI)
	extension := strings.ToLower(filepath.Ext(path))
	typeScript := extension == ".ts" || extension == ".tsx" || extension == ".mts" || extension == ".cts"
	return lexer.Options{JSX: !typeScript || extension == ".tsx", TypeScript: typeScript}
}

func FromDisk(path string) (*Document, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Open(URI(path), string(raw)), nil
}

func URI(path string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path}
	uri.RawPath = strings.ReplaceAll(uri.EscapedPath(), "@", "%40")
	return uri.String()
}

func FilePath(uri string) (string, bool) {
	parsed, err := url.Parse(uri)
	if err != nil || parsed.Scheme != "file" || parsed.Host != "" && parsed.Host != "localhost" {
		return "", false
	}
	path := filepath.FromSlash(parsed.Path)
	if len(path) >= 3 && path[0] == filepath.Separator && path[2] == ':' {
		path = path[1:]
	}
	return path, filepath.IsAbs(path)
}

func WorkspaceSymbols(root, query string) []WorkspaceSymbol {
	query = strings.ToLower(query)
	symbols := make([]WorkspaceSymbol, 0)
	for _, path := range workspaceSources([]string{root}) {
		doc, err := FromDisk(path)
		if err != nil {
			continue
		}
		for _, symbol := range doc.Symbols() {
			if strings.Contains(strings.ToLower(symbol.Name), query) {
				symbols = append(symbols, WorkspaceSymbol{symbol.Name, symbol.Kind, Location{doc.URI, symbol.SelectionRange}, ""})
			}
			if symbol.Children != nil {
				for _, child := range *symbol.Children {
					if strings.Contains(strings.ToLower(child.Name), query) {
						kind := 13
						if child.Kind == 6 {
							kind = 12
						}
						symbols = append(symbols, WorkspaceSymbol{child.Name, kind, Location{doc.URI, child.SelectionRange}, symbol.Name})
					}
				}
			}
		}
	}
	return symbols
}

// Each worker writes only its own slots. Callers consume the results in
// source order after all workers finish.
func readWorkspaceBatch(count int, read func(int)) {
	workers := min(4, runtime.GOMAXPROCS(0), count)
	load := func(start int) {
		for i := start; i < count; i += workers {
			read(i)
		}
	}
	var wg sync.WaitGroup
	for i := 1; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			load(i)
		}()
	}
	load(0)
	wg.Wait()
}

func workspaceSources(roots []string) []string {
	return appendWorkspaceSources(nil, roots)
}

// Read siblings together but visit them in the same depth-first order as
// the directory stack. That order breaks ties between extension providers.
func appendWorkspaceSources(files, dirs []string) []string {
	for len(dirs) > 0 {
		start := max(0, len(dirs)-64)
		batch := dirs[start:]
		dirs = dirs[:start]
		entries := make([][]os.DirEntry, len(batch))
		readWorkspaceBatch(len(batch), func(i int) {
			if found, err := os.ReadDir(batch[i]); err == nil {
				entries[i] = found
			}
		})
		for i := len(batch) - 1; i >= 0; i-- {
			var children []string
			for _, entry := range entries[i] {
				name := entry.Name()
				if name == "node_modules" || strings.HasPrefix(name, ".") {
					continue
				}
				if entry.IsDir() {
					children = append(children, filepath.Join(batch[i], name))
				} else if entry.Type().IsRegular() && filepath.Ext(name) == ".vx" {
					files = append(files, filepath.Join(batch[i], name))
				}
			}
			entries[i] = nil
			if len(children) > 0 {
				files = appendWorkspaceSources(files, children)
			}
		}
	}
	return files
}

func (d *Document) Symbols() []DocumentSymbol {
	symbols := make([]DocumentSymbol, 0)
	if d.Program == nil {
		return symbols
	}
	for _, node := range d.Program.Body {
		if export, ok := node.(*syntax.Export); ok {
			node = export.Declaration
		}
		switch n := node.(type) {
		case *syntax.Class:
			children := make([]DocumentSymbol, 0, len(n.Members))
			for _, member := range n.Members {
				switch m := member.(type) {
				case *syntax.Field:
					children = append(children, DocumentSymbol{m.Name.Name, 8, LSPRange(m), LSPRange(m.Name), nil})
				case *syntax.Method:
					kind := 6
					if m.Accessor != "" {
						kind = 7
					}
					span, selection := LSPRange(m), LSPRange(m.Name)
					if compare(selection.Start, span.Start) < 0 {
						span.Start = selection.Start
					}
					if compare(selection.End, span.End) > 0 {
						span.End = selection.End
					}
					children = append(children, DocumentSymbol{m.Name.Name, kind, span, selection, nil})
				}
			}
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 5, LSPRange(n), LSPRange(n.Name), &children})
		case *syntax.Interface:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.TypeAlias:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.Variable:
			for _, declarator := range n.Declarators() {
				for _, name := range syntax.BindingIdentifiers(declarator.Name) {
					symbols = append(symbols, DocumentSymbol{name.Name, 13, LSPRange(declarator), LSPRange(name), nil})
				}
			}
		case *syntax.Function:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 12, LSPRange(n), LSPRange(n.Name), nil})
		}
	}
	return symbols
}

func compare(a, b Position) int {
	if a.Line != b.Line {
		return cmp.Compare(a.Line, b.Line)
	}
	return cmp.Compare(a.Character, b.Character)
}

func (r Range) contains(p Position) bool {
	return compare(r.Start, p) <= 0 && compare(p, r.End) <= 0
}

func FromSourceRange(location lexer.Range) Range {
	return Range{Position{location.Start.Line, location.Start.Column}, Position{location.End.Line, location.End.Column}}
}

func LSPRange(node syntax.Node) Range { return FromSourceRange(node.Location()) }

func (d *Document) bindingAt(p Position) (*analysis.Binding, *syntax.Identifier) {
	if d.Analysis == nil {
		return nil, nil
	}
	var selected *syntax.Identifier
	for id, binding := range d.Analysis.Bindings {
		if binding.Name != nil && LSPRange(id).contains(p) && (selected == nil || id.Range.Start.Offset > selected.Range.Start.Offset) {
			selected = id
		}
	}
	return d.Analysis.Bindings[selected], selected
}

type RenamePreparation struct {
	Range       Range  `json:"range"`
	Placeholder string `json:"placeholder"`
}

func (d *Document) PrepareRename(position Position) *RenamePreparation {
	if spec := importedAliasAt(d, position); spec != nil {
		return &RenamePreparation{Range: LSPRange(spec.Imported), Placeholder: spec.Imported.Name}
	}
	member := d.memberAt(position)
	if _, property := d.renameableMember(member); property != nil {
		if _, extension := d.Analysis.MemberExtension(member); !extension {
			return &RenamePreparation{Range: property.span, Placeholder: property.name}
		}
	}
	if parameter, location := d.documentationParameterAt(position); parameter != nil {
		return &RenamePreparation{Range: location, Placeholder: parameter.Name}
	}
	if annotation, name := d.localAnnotationAt(position); annotation != nil {
		return &RenamePreparation{Range: LSPRange(name), Placeholder: annotation.Name.Name}
	}
	binding, identifier := d.bindingAt(position)
	if binding == nil {
		if group, span := d.localFieldAt(position); group != nil {
			return &RenamePreparation{Range: span, Placeholder: group.name}
		}
		if target := d.typeSymbolAt(position, binding); target != nil && target.renameable() {
			return &RenamePreparation{Range: target.span, Placeholder: target.name}
		}
	}
	if binding == nil {
		return nil
	}
	if path, ok := FilePath(d.URI); ok {
		if source := binding.SourcePath(); source != "" && source != path {
			switch binding.Declaration.(type) {
			case *syntax.Field, *syntax.PrimaryParameter:
				if filepath.Ext(source) == ".vx" {
					return &RenamePreparation{Range: LSPRange(identifier), Placeholder: identifier.Name}
				}
			}
			return nil
		}
	}
	return &RenamePreparation{Range: LSPRange(identifier), Placeholder: binding.Name.Name}
}

func (d *Document) References(p Position, includeDeclaration bool) []Location {
	if references, found := d.specialReferences(p, includeDeclaration, nil); found {
		return references
	}
	target, _ := d.bindingAt(p)
	return d.referencesTo(target, includeDeclaration)
}

func (d *Document) referencesTo(target *analysis.Binding, includeDeclaration bool) []Location {
	locations := make([]Location, 0)
	if target == nil {
		return locations
	}
	for id, binding := range d.Analysis.Bindings {
		if binding == target && (includeDeclaration || id != binding.Name) {
			locations = append(locations, Location{d.URI, LSPRange(id)})
		}
	}
	slices.SortFunc(locations, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
	if target.Kind == "parameter" {
		for _, span := range d.documentationParameterReferences(target.Name) {
			locations = append(locations, Location{d.URI, span})
		}
	}
	return locations
}

func (d *Document) Format() ([]Edit, error) {
	formatted, err := formatting.Format(d.Source)
	if err != nil {
		return nil, err
	}
	if formatted != "" {
		formatted += "\n"
	}
	line := strings.Count(d.Source, "\n")
	end := d.Source[strings.LastIndexByte(d.Source, '\n')+1:]
	column := len(utf16.Encode([]rune(end)))
	return []Edit{{Range: Range{End: Position{line, column}}, NewText: formatted}}, nil
}

// FormatRange makes a single edit and preserves the selected lines' base indentation.
func (d *Document) FormatRange(selection Range) ([]Edit, error) {
	if compare(selection.Start, selection.End) > 0 {
		selection.Start, selection.End = selection.End, selection.Start
	}
	start := byteOffset(d.Source, Position{max(0, selection.Start.Line), max(0, selection.Start.Character)})
	end := byteOffset(d.Source, Position{max(0, selection.End.Line), max(0, selection.End.Character)})
	selected := d.Source[start:end]
	lines := strings.Split(selected, "\n")
	indent := commonIndent(lines)
	for index, line := range lines {
		lines[index] = strings.TrimPrefix(line, indent)
	}
	formatted, err := formatting.Format(strings.Join(lines, "\n"))
	if err != nil {
		return nil, err
	}
	lines = strings.Split(formatted, "\n")
	for index, line := range lines {
		if line != "" {
			lines[index] = indent + line
		}
	}
	formatted = strings.Join(lines, "\n")
	if strings.HasSuffix(selected, "\n") {
		formatted += "\n"
	}
	return []Edit{{Range: selection, NewText: formatted}}, nil
}

func commonIndent(lines []string) string {
	var indent string
	found := false
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		length := len(line) - len(strings.TrimLeft(line, " \t"))
		if !found {
			indent, found = line[:length], true
			continue
		}
		length = min(length, len(indent))
		for length > 0 && !strings.HasPrefix(line, indent[:length]) {
			length--
		}
		indent = indent[:length]
	}
	return indent
}

// Apply applies a single LSP edit, converting UTF-16 columns to byte offsets.
func Apply(source string, edit Edit) string {
	start := byteOffset(source, edit.Range.Start)
	end := byteOffset(source, edit.Range.End)
	if start > end {
		return source
	}
	return source[:start] + edit.NewText + source[end:]
}

func byteOffset(source string, pos Position) int {
	if pos.Line < 0 || pos.Character < 0 {
		return 0
	}
	offset := 0
	for range pos.Line {
		next := strings.IndexAny(source[offset:], "\r\n")
		if next < 0 {
			return len(source)
		}
		offset += next + 1
		if source[offset-1] == '\r' && offset < len(source) && source[offset] == '\n' {
			offset++
		}
	}
	for seen := 0; offset < len(source) && seen < pos.Character; {
		r, size := utf8.DecodeRuneInString(source[offset:])
		if r == '\r' || r == '\n' {
			break
		}
		seen++
		if r > 0xffff {
			seen++
			if seen > pos.Character {
				break
			}
		}
		offset += size
	}
	return offset
}
