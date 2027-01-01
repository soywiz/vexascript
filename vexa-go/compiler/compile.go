package compiler

import (
	"slices"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type CompileOptions struct {
	Path           string
	Declarations   *modulegraph.EditorDeclarations
	OpenProgram    func(string) (*syntax.Program, bool)
	TrackScopes    bool
	Test           bool
	SkipTypeChecks bool
}

var testTypeDeclarations = sync.OnceValue(func() []syntax.Node {
	parsed, err := ParseSource(vexascript.TestDeclarations, "test-declarations.vx", Strict)
	if err != nil {
		panic("Invalid embedded test declarations: " + err.Error())
	}
	return parsed.Body
})

// CompileParsedSource analyzes a parsed document, including recovered editor trees.
func CompileParsedSource(program *syntax.Program, options CompileOptions) *analysis.Result {
	if program == nil {
		return nil
	}
	var resolved analysis.Options
	if options.Path != "" {
		resolved = options.Declarations.Options(options.Path, program, options.OpenProgram)
	}
	if options.Test {
		resolved.AmbientDeclarations = slices.Concat(resolved.AmbientDeclarations, testTypeDeclarations())
	}
	resolved.TrackScopes = options.TrackScopes
	resolved.SkipTypeChecks = options.SkipTypeChecks
	return analysis.Analyze(program, resolved)
}
