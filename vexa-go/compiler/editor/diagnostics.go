package editor

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type Diagnostic struct {
	Range    Range  `json:"range"`
	Severity int    `json:"severity"`
	Source   string `json:"source"`
	Code     string `json:"code"`
	Message  string `json:"message"`
	Data     any    `json:"data,omitempty"`
	Tags     []int  `json:"tags,omitempty"`
}

func IssueDiagnostics(items []Diagnostic, issues []analysis.Issue) []Diagnostic {
	for _, issue := range issues {
		severity := DiagnosticSeverityError
		if issue.Warning {
			severity = DiagnosticSeverityWarning
		}
		span := issue.Range
		if issue.EditorRange != nil {
			span = *issue.EditorRange
		}
		items = append(items, Diagnostic{
			Range: FromSourceRange(span), Severity: severity, Source: "vexa-sema",
			Code: issue.Code, Message: issue.Message, Data: issue.Data,
		})
	}
	return items
}

func CollectDiagnosticsFromSession(doc *Document) []Diagnostic {
	items := make([]Diagnostic, 0)
	if doc != nil {
		if doc.Program != nil {
			for _, recovered := range doc.Program.RecoveredErrors {
				items = append(items, Diagnostic{Range: FromSourceRange(recovered.Token.Range), Severity: DiagnosticSeverityError, Source: "vexa-ls",
					Code: analysis.CodeParserError, Message: recovered.Message})
			}
		}
		if doc.Analysis != nil {
			items = IssueDiagnostics(items, doc.Analysis.Issues)
			for _, identifier := range doc.Analysis.UnusedImports() {
				items = append(items, Diagnostic{
					Range: LSPRange(identifier), Severity: DiagnosticSeverityHint, Source: "vexa-ls", Code: analysis.CodeStyleUnusedImport,
					Message: fmt.Sprintf("Imported symbol '%s' is never used.", identifier.Name), Tags: []int{DiagnosticTagUnnecessary},
				})
			}
		} else if issue, ok := compiler.ParseIssue(doc.ParseError); ok {
			items = append(items, Diagnostic{Range: FromSourceRange(issue.Range), Severity: DiagnosticSeverityError, Source: "vexa-ls",
				Code: issue.Code, Message: issue.Message})
		}
		if doc.Program != nil && strings.Contains(doc.Source, "any") {
			visitTypeAnnotations(doc.Program, func(annotation *syntax.Identifier) {
				if !strings.Contains(annotation.Name, "any") {
					return
				}
				tokens := doc.Program.TypeTokens(annotation.Range)
				for index, token := range tokens {
					if token.Kind != lexer.Identifier || token.Value.String() != "any" {
						continue
					}
					value := func(i int) string {
						if i < 0 || i >= len(tokens) {
							return ""
						}
						return tokens[i].Value.String()
					}
					previous, next := value(index-1), value(index+1)
					if previous == "." || previous == "typeof" || next == ":" || next == "?" && value(index+2) == ":" {
						continue
					}
					items = append(items, Diagnostic{
						Range:    FromSourceRange(token.Range),
						Severity: DiagnosticSeverityWarning, Source: "vexa-ls", Code: analysis.CodeStyleAvoidAny, Message: "VexaScript: avoid 'any' when possible.",
					})
				}
			})
		}
	}
	return items
}
