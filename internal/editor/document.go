// Package editor provides shared document features to the LSP and MCP servers.
package editor

import (
	"cmp"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/formatting"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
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
}

type Document struct {
	URI        string
	Source     string
	Program    *syntax.Program
	Analysis   *analysis.Result
	ParseError error
}

func Open(uri, source string) *Document {
	doc := &Document{URI: uri, Source: source}
	doc.Program, doc.ParseError = syntax.Parse(source, doc.lexerOptions())
	if doc.Program != nil {
		doc.Analysis = analysis.Analyze(doc.Program, analysis.Options{})
	}
	return doc
}

func (d *Document) lexerOptions() lexer.Options {
	path, _ := FilePath(d.URI)
	extension := strings.ToLower(filepath.Ext(path))
	return lexer.Options{JSX: extension != ".ts", TypeScript: extension == ".ts" || extension == ".tsx"}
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
	directories := []string{root}
	for len(directories) > 0 {
		dir := directories[len(directories)-1]
		directories = directories[:len(directories)-1]
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.Name() == "node_modules" || strings.HasPrefix(entry.Name(), ".") {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			if entry.IsDir() {
				directories = append(directories, path)
				continue
			}
			if !entry.Type().IsRegular() || filepath.Ext(path) != ".vx" {
				continue
			}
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
	}
	return symbols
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
					children = append(children, DocumentSymbol{m.Name.Name, 6, LSPRange(m), LSPRange(m.Name), nil})
				}
			}
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 5, LSPRange(n), LSPRange(n.Name), &children})
		case *syntax.Interface:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.TypeAlias:
			symbols = append(symbols, DocumentSymbol{n.Name.Name, 11, LSPRange(n), LSPRange(n.Name), nil})
		case *syntax.Variable:
			for _, name := range syntax.BindingIdentifiers(n.Name) {
				symbols = append(symbols, DocumentSymbol{name.Name, 13, LSPRange(n), LSPRange(name), nil})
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

func (d *Document) Definition(p Position) *Location {
	binding, _ := d.bindingAt(p)
	if binding == nil {
		return nil
	}
	if decl, ok := binding.Declaration.(*syntax.Import); ok {
		for _, specifier := range decl.Specifiers {
			if specifier.BoundName() == binding.Name {
				if loc := d.importDefinition(decl.Path(), specifier.Imported.Name); loc != nil {
					return loc
				}
				break
			}
		}
	}
	return &Location{d.URI, LSPRange(binding.Name)}
}

func (d *Document) importDefinition(specifier, name string) *Location {
	path, ok := FilePath(d.URI)
	if !ok {
		return nil
	}
	target, err := modulegraph.Resolve(path, specifier)
	if err != nil || target == "" {
		return nil
	}
	doc, err := FromDisk(target)
	if err != nil {
		return nil
	}
	for _, symbol := range doc.Symbols() {
		if symbol.Name == name {
			return &Location{doc.URI, symbol.SelectionRange}
		}
	}
	return nil
}

func (d *Document) References(p Position, includeDeclaration bool) []Location {
	locations := make([]Location, 0)
	target, _ := d.bindingAt(p)
	if target == nil {
		return locations
	}
	for id, binding := range d.Analysis.Bindings {
		if binding == target && (includeDeclaration || id != binding.Name) {
			locations = append(locations, Location{d.URI, LSPRange(id)})
		}
	}
	slices.SortFunc(locations, func(a, b Location) int { return compare(a.Range.Start, b.Range.Start) })
	return locations
}

func (d *Document) Rename(p Position, newName string) (*WorkspaceEdit, error) {
	tokens, err := lexer.Tokenize(newName, lexer.Options{})
	if err != nil || len(tokens) != 2 || tokens[0].Kind != lexer.Identifier || tokens[0].Value.String() != newName {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}
	if _, err := syntax.Parse("let "+newName+" = 0", lexer.Options{}); err != nil {
		return nil, fmt.Errorf("Invalid identifier %q", newName)
	}

	binding, _ := d.bindingAt(p)
	if binding != nil {
		if imported, ok := binding.Declaration.(*syntax.Import); ok {
			for _, specifier := range imported.Specifiers {
				if specifier.BoundName() == binding.Name && specifier.Local == nil {
					return nil, fmt.Errorf("Cross-file rename is still being ported to Go")
				}
			}
		}
	}
	refs := d.References(p, true)
	if len(refs) == 0 {
		return nil, nil
	}
	edits := make([]Edit, len(refs))
	for i, ref := range refs {
		edits[i] = Edit{ref.Range, newName}
	}
	return &WorkspaceEdit{map[string][]Edit{d.URI: edits}}, nil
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
