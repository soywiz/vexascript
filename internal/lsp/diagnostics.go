package lsp

import (
	"errors"
	"strconv"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
)

type diagnostic struct {
	Range    editor.Range `json:"range"`
	Severity int          `json:"severity"`
	Source   string       `json:"source"`
	Code     string       `json:"code"`
	Message  string       `json:"message"`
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
		items = append(items, diagnostic{editor.FromSourceRange(issue.Range), 1, "vexa-sema", issue.Code, issue.Message})
	}
	return items
}

func diagnostics(doc *editor.Document) []diagnostic {
	items := make([]diagnostic, 0)
	if doc != nil {
		if doc.Analysis != nil {
			items = issueDiagnostics(items, doc.Analysis.Issues)
		} else {
			var lexError *lexer.Error
			var parseError *syntax.Error
			switch {
			case errors.As(doc.ParseError, &lexError):
				items = append(items, diagnostic{editor.FromSourceRange(lexError.Range), 1, "vexa-ls", "MYL1001", lexError.Message})
			case errors.As(doc.ParseError, &parseError):
				items = append(items, diagnostic{editor.FromSourceRange(parseError.Token.Range), 1, "vexa-ls", "MYL1000", parseError.Message})
			}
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
	return modulegraph.DiagnoseImports(path, doc.Program, func(path string) (*syntax.Program, bool) {
		if open, found := s.docs[editor.URI(path)]; found {
			return open.Program, true
		}
		return nil, false
	})
}

func (s *server) documentDiagnostics(doc *editor.Document) []diagnostic {
	imports := s.importDiagnostics(doc)
	items := issueDiagnostics(diagnostics(doc), imports.MissingModules)
	return issueDiagnostics(items, imports.MissingExports)
}

func (s *server) workspaceDiagnostics() workspaceDiagnosticReport {
	report := workspaceDiagnosticReport{Items: make([]workspaceDocumentDiagnosticReport, 0, len(s.documentURIs))}
	for _, uri := range s.documentURIs {
		open := s.docs[uri]
		items := issueDiagnostics([]diagnostic{}, s.importDiagnostics(open.Document).MissingExports)
		report.Items = append(report.Items, workspaceDocumentDiagnosticReport{
			documentDiagnosticReport: documentDiagnosticReport{Kind: "full", Items: items, ResultID: strconv.Itoa(open.version)},
			URI:                      uri, Version: open.version,
		})
	}
	return report
}

func (s *server) publish(uri string, doc *editor.Document) error {
	return s.send("textDocument/publishDiagnostics", map[string]any{"uri": uri, "diagnostics": s.documentDiagnostics(doc)})
}
