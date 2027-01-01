// Package editor provides shared document features to the LSP and MCP servers.
package editor

import (
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/compiler"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
	declarations           *modulegraph.EditorDeclarations
	contextualFieldLookups atomic.Uint64
}

func Open(uri, source string) *Document {
	return OpenWithImports(uri, source, nil)
}

// ParseDocument keeps the current syntax available to importers while the
// language server defers type checking during a member completion session.
func ParseDocument(uri, source string) *Document {
	doc := &Document{URI: uri, Source: source}
	path, _ := FilePath(uri)
	doc.Program, doc.ParseError = compiler.ParseSource(source, path, compiler.ForEditor)
	return doc
}

func OpenWithImports(uri, source string, openProgram func(string) (*syntax.Program, bool)) *Document {
	doc := ParseDocument(uri, source)
	doc.AnalyzeWithDeclarations(nil, openProgram)
	return doc
}

func (doc *Document) AnalyzeWithDeclarations(declarations *modulegraph.EditorDeclarations, openProgram func(string) (*syntax.Program, bool)) {
	doc.declarations = declarations
	path, ok := FilePath(doc.URI)
	if !ok {
		path = ""
	}
	doc.Analysis = compiler.CompileParsedSource(doc.Program, compiler.CompileOptions{
		Path: path, Declarations: declarations, OpenProgram: openProgram, TrackScopes: true,
		Test: strings.HasSuffix(path, ".test.vx"),
	})
}

func (d *Document) lexerOptions() lexer.Options {
	path, _ := FilePath(d.URI)
	return compiler.ForEditor.LexerOptions(path)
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
