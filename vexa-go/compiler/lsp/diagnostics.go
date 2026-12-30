package lsp

import (
	"strconv"
	"time"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
)

type documentDiagnosticReport struct {
	Kind     string              `json:"kind"`
	Items    []editor.Diagnostic `json:"items"`
	ResultID string              `json:"resultId,omitempty"`
}

type workspaceDocumentDiagnosticReport struct {
	documentDiagnosticReport
	URI     string `json:"uri"`
	Version int    `json:"version"`
}

type workspaceDiagnosticReport struct {
	Items []workspaceDocumentDiagnosticReport `json:"items"`
}

func (s *server) documentReport(uri string, open openDocument) documentDiagnosticReport {
	if open.Document == nil {
		return documentDiagnosticReport{Kind: "full", Items: []editor.Diagnostic{}}
	}
	cached := s.documentArtifacts(uri)
	if cached.diagnostics != nil {
		s.logCacheTiming("textDocument/diagnostic", "hit", open.version)
		return *cached.diagnostics
	}
	s.logCacheTiming("textDocument/diagnostic", "miss", open.version)
	started := time.Now()
	report := documentDiagnosticReport{
		Kind: "full", Items: s.documentDiagnostics(open.Document), ResultID: strconv.Itoa(open.version),
	}
	s.logElapsedTiming("textDocument/diagnostic::localDiagnostics", started)
	s.logElapsedTiming("textDocument/diagnostic", started)
	cached.diagnostics = &report
	return report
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

func (s *server) documentDiagnostics(doc *editor.Document) []editor.Diagnostic {
	imports := s.importDiagnostics(doc)
	items := editor.IssueDiagnostics(editor.CollectDiagnosticsFromSession(doc), imports.MissingModules)
	items = editor.IssueDiagnostics(items, imports.MissingExports)
	if doc != nil && doc.Analysis != nil {
		items = editor.IssueDiagnostics(items, doc.Analysis.CrossFileIssues)
	}
	return items
}

func (s *server) workspaceDiagnostics() workspaceDiagnosticReport {
	report := workspaceDiagnosticReport{Items: make([]workspaceDocumentDiagnosticReport, 0, len(s.documentURIs))}
	for _, uri := range s.documentURIs {
		open := s.currentDocument(uri)
		s.documentArtifacts(uri).analysisResolved = true
		items := editor.IssueDiagnostics([]editor.Diagnostic{}, s.importDiagnostics(open.Document).MissingExports)
		report.Items = append(report.Items, workspaceDocumentDiagnosticReport{
			documentDiagnosticReport: documentDiagnosticReport{Kind: "full", Items: items, ResultID: strconv.Itoa(open.version)},
			URI:                      uri, Version: open.version,
		})
	}
	return report
}
