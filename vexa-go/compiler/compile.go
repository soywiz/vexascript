package compiler

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type CompileOptions struct {
	Path           string
	Declarations   *modulegraph.EditorDeclarations
	OpenProgram    func(string) (*syntax.Program, bool)
	TrackScopes    bool
	SkipTypeChecks bool
}

// CompileParsedSource analyzes a parsed document, including recovered editor trees.
func CompileParsedSource(program *syntax.Program, options CompileOptions) *analysis.Result {
	if program == nil {
		return nil
	}
	var resolved analysis.Options
	if options.Path != "" {
		resolved = options.Declarations.Options(options.Path, program, options.OpenProgram)
	}
	resolved.TrackScopes = options.TrackScopes
	resolved.SkipTypeChecks = options.SkipTypeChecks
	return analysis.Analyze(program, resolved)
}
