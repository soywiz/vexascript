// Package compiler coordinates parsing and analysis for the CLI and editor.
package compiler

import (
	"errors"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ParseMode uint8

const (
	Strict ParseMode = iota
	ForCompilation
	ForEditor
)

func (mode ParseMode) LexerOptions(path string) lexer.Options {
	ext := strings.ToLower(filepath.Ext(path))
	typeScript := ext == ".ts" || ext == ".tsx" || mode == ForEditor && (ext == ".mts" || ext == ".cts")
	return lexer.Options{JSX: !typeScript || ext == ".tsx", TypeScript: typeScript}
}

func ParseSource(source, path string, mode ParseMode) (*syntax.Program, error) {
	options := mode.LexerOptions(path)
	if mode == ForCompilation {
		return syntax.ParseForCompilation(source, options)
	}
	program, err := syntax.Parse(source, options)
	if _, failed := err.(*syntax.Error); failed && mode == ForEditor {
		if recovered, recoveryErr := syntax.ParseForEditor(source, options); recoveryErr == nil && len(recovered.RecoveredErrors) > 0 {
			return recovered, nil
		}
	}
	return program, err
}

// ParseIssue preserves source ranges so CLI and LSP diagnostics agree.
func ParseIssue(err error) (analysis.Issue, bool) {
	var token *lexer.Error
	var parse *syntax.Error
	switch {
	case errors.As(err, &token):
		return analysis.Issue{Code: analysis.CodeTokenizeError, Message: token.Message, Range: token.Range}, true
	case errors.As(err, &parse):
		return analysis.Issue{Code: analysis.CodeParserError, Message: parse.Message, Range: parse.Token.Range}, true
	default:
		return analysis.Issue{}, false
	}
}
