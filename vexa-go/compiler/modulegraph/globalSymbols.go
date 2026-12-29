package modulegraph

import (
	"maps"
	"path/filepath"
	"slices"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (sources *declarationSources) projectGlobals(path string) ambientDeclarations {
	globals := project.ResolveGlobalSymbols(filepath.Dir(path))
	declarations := ambientDeclarations{origins: make(map[syntax.Node]string)}
	for _, file := range globals.SourceFiles() {
		if program := sources.program(file); program != nil {
			declarations.addGlobals(file, program.Body)
		}
	}
	return declarations
}

func (declarations ambientDeclarations) withGlobals(globals ambientDeclarations) ambientDeclarations {
	if len(globals.globals) == 0 {
		return declarations
	}
	if declarations.scopes == nil {
		declarations.scopes = globals.scopes
	} else if len(globals.scopes) != 0 {
		declarations.scopes = maps.Clone(declarations.scopes)
		maps.Copy(declarations.scopes, globals.scopes)
	}
	declarations.globals = slices.Concat(declarations.globals, globals.globals)
	if declarations.origins == nil {
		declarations.origins = globals.origins
	} else {
		declarations.origins = maps.Clone(declarations.origins)
		maps.Copy(declarations.origins, globals.origins)
	}
	return declarations
}
