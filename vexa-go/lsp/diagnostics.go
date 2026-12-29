package lsp

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/analysis"
	"github.com/soywiz/vexascript/vexa-go/editor"
	"github.com/soywiz/vexascript/vexa-go/lexer"
	"github.com/soywiz/vexascript/vexa-go/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/syntax"
)

type diagnostic struct {
	Range    editor.Range `json:"range"`
	Severity int          `json:"severity"`
	Source   string       `json:"source"`
	Code     string       `json:"code"`
	Message  string       `json:"message"`
	Data     any          `json:"data,omitempty"`
	Tags     []int        `json:"tags,omitempty"`
}

type documentDiagnosticReport struct {
	Kind     string       `json:"kind"`
	Items    []diagnostic `json:"items"`
	ResultID string       `json:"resultId,omitempty"`
}

type workspaceDocumentDiagnosticReport struct {
	documentDiagnosticReport
	URI     string `json:"uri"`
	Version int    `json:"version"`
}

type workspaceDiagnosticReport struct {
	Items []workspaceDocumentDiagnosticReport `json:"items"`
}

func issueDiagnostics(items []diagnostic, issues []analysis.Issue) []diagnostic {
	for _, issue := range issues {
		severity := 1
		if issue.Warning {
			severity = 2
		}
		span := issue.Range
		if issue.EditorRange != nil {
			span = *issue.EditorRange
		}
		items = append(items, diagnostic{
			Range: editor.FromSourceRange(span), Severity: severity, Source: "vexa-sema",
			Code: issue.Code, Message: issue.Message, Data: issue.Data,
		})
	}
	return items
}

func diagnostics(doc *editor.Document) []diagnostic {
	items := make([]diagnostic, 0)
	if doc != nil {
		if doc.Program != nil {
			for _, recovered := range doc.Program.RecoveredErrors {
				items = append(items, diagnostic{Range: editor.FromSourceRange(recovered.Token.Range), Severity: 1, Source: "vexa-ls",
					Code: "MYL1000", Message: recovered.Message})
			}
		}
		if doc.Analysis != nil {
			items = issueDiagnostics(items, doc.Analysis.Issues)
			for _, identifier := range doc.Analysis.UnusedImports() {
				items = append(items, diagnostic{
					Range: editor.LSPRange(identifier), Severity: 4, Source: "vexa-ls", Code: "MYL3002",
					Message: fmt.Sprintf("Imported symbol '%s' is never used.", identifier.Name), Tags: []int{1},
				})
			}
		} else {
			var lexError *lexer.Error
			var parseError *syntax.Error
			switch {
			case errors.As(doc.ParseError, &lexError):
				items = append(items, diagnostic{Range: editor.FromSourceRange(lexError.Range), Severity: 1, Source: "vexa-ls",
					Code: "MYL1001", Message: lexError.Message})
			case errors.As(doc.ParseError, &parseError):
				items = append(items, diagnostic{Range: editor.FromSourceRange(parseError.Token.Range), Severity: 1, Source: "vexa-ls",
					Code: "MYL1000", Message: parseError.Message})
			}
		}
		if index := strings.Index(doc.Source, "any"); index >= 0 {
			prefix := doc.Source[:index]
			line := strings.Count(prefix, "\n")
			linePrefix := prefix[strings.LastIndex(prefix, "\n")+1:]
			column := len(utf16.Encode([]rune(linePrefix)))
			items = append(items, diagnostic{
				Range:    editor.Range{Start: editor.Position{Line: line, Character: column}, End: editor.Position{Line: line, Character: column + 3}},
				Severity: 2, Source: "vexa-ls", Code: "MYL3001", Message: "VexaScript: avoid 'any' when possible.",
			})
		}
	}
	return items
}

func (s *server) importDiagnostics(doc *editor.Document) modulegraph.ImportDiagnostics {
	if doc == nil || doc.Program == nil {
		return modulegraph.ImportDiagnostics{}
	}
	path, ok := editor.FilePath(doc.URI)
	if !ok {
		return modulegraph.ImportDiagnostics{}
	}
	return s.docs[doc.URI].declarations.DiagnoseImports(path, doc.Program, s.openProgram)
}

func (s *server) documentDiagnostics(doc *editor.Document) []diagnostic {
	imports := s.importDiagnostics(doc)
	items := issueDiagnostics(diagnostics(doc), imports.MissingModules)
	items = issueDiagnostics(items, imports.MissingExports)
	if doc != nil && doc.Analysis != nil {
		items = issueDiagnostics(items, doc.Analysis.CrossFileIssues)
	}
	return items
}

func (s *server) workspaceDiagnostics() workspaceDiagnosticReport {
	report := workspaceDiagnosticReport{Items: make([]workspaceDocumentDiagnosticReport, 0, len(s.documentURIs))}
	for _, uri := range s.documentURIs {
		open := s.currentDocument(uri)
		s.documentArtifacts(uri).analysisResolved = true
		items := issueDiagnostics([]diagnostic{}, s.importDiagnostics(open.Document).MissingExports)
		report.Items = append(report.Items, workspaceDocumentDiagnosticReport{
			documentDiagnosticReport: documentDiagnosticReport{Kind: "full", Items: items, ResultID: strconv.Itoa(open.version)},
			URI:                      uri, Version: open.version,
		})
	}
	return report
}
