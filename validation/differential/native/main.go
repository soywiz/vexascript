// Command native runs the production Go compiler on a stream of isolated
// single-file trials. The driver owns the process deadline and the seed.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/soywiz/vexascript/vexa-go/compiler"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/formatting"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/runtime/jsemit"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type diagnostic struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	Severity string `json:"severity"`
	Range    [4]int `json:"range"`
}

type snapshot struct {
	Tokens    any             `json:"tokens,omitempty"`
	AST       *syntax.Program `json:"ast,omitempty"`
	Issues    []diagnostic    `json:"issues"`
	Type      string          `json:"type,omitempty"`
	Code      string          `json:"code,omitempty"`
	Unchecked string          `json:"unchecked,omitempty"`
	Formatted *string         `json:"formatted,omitempty"`
	Stable    bool            `json:"stable"`
}

func (s *snapshot) add(issue analysis.Issue) {
	span := issue.Range
	level := "error"
	if issue.Warning {
		level = "warning"
	}
	s.Issues = append(s.Issues, diagnostic{issue.Code, issue.Message, level,
		[4]int{span.Start.Line, span.Start.Column, span.End.Line, span.End.Column}})
}

func (s *snapshot) parseError(err error) {
	issue, ok := compiler.ParseIssue(err)
	if !ok {
		panic(err)
	}
	s.add(issue)
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func inspect(source string) snapshot {
	out := snapshot{Issues: []diagnostic{}}
	tokens, err := lexer.Tokenize(source, lexer.Options{JSX: true})
	if err != nil {
		out.parseError(err)
		return out
	}
	out.Tokens = tokens
	program, err := compiler.ParseSource(source, "input.vx", compiler.ForEditor)
	if err != nil {
		out.parseError(err)
		return out
	}
	out.AST = program
	if len(program.RecoveredErrors) > 0 {
		for _, problem := range program.RecoveredErrors {
			out.parseError(problem)
		}
		return out
	}
	formatted := must(formatting.Format(source))
	out.Formatted = &formatted
	out.Stable = formatted == must(formatting.Format(formatted))
	checked := compiler.CompileParsedSource(program, compiler.CompileOptions{})
	failed := false
	for _, issue := range checked.Issues {
		out.add(issue)
		failed = failed || !issue.Warning
	}
	if failed {
		return out
	}
	for _, node := range program.Body {
		if variable, ok := node.(*syntax.Variable); ok {
			if id, ok := variable.Name.(*syntax.Identifier); ok && id.Name == "answer" {
				out.Type = checked.Types[variable.Initializer]
			}
		}
	}
	out.Code = must(jsemit.Emit(program, checked, jsemit.Options{})).Code
	unchecked := compiler.CompileParsedSource(program, compiler.CompileOptions{SkipTypeChecks: true})
	out.Unchecked = must(jsemit.Emit(program, unchecked, jsemit.Options{})).Code
	return out
}

func main() {
	reader, writer := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	writer.SetEscapeHTML(false)
	for {
		var source string
		if err := reader.Decode(&source); errors.Is(err, io.EOF) {
			return
		} else if err != nil {
			panic(err)
		}
		if err := writer.Encode(inspect(source)); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
}
