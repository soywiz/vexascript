package lsp

import (
	"errors"

	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/lexer"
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

func diagnostics(doc *editor.Document) []diagnostic {
	items := make([]diagnostic, 0)
	if doc != nil {
		if doc.Analysis != nil {
			for _, issue := range doc.Analysis.Issues {
				items = append(items, diagnostic{editor.FromSourceRange(issue.Range), 1, "vexa-sema", issue.Code, issue.Message})
			}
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

func (s *server) publish(uri string, doc *editor.Document) error {
	return s.send("textDocument/publishDiagnostics", map[string]any{"uri": uri, "diagnostics": diagnostics(doc)})
}
