package modulegraph

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

type sourceTypes map[string]*syntax.Program

// SourceTypeImports loads type declarations for a single-file build.
func SourceTypeImports(path string, program *syntax.Program) map[string]analysis.TypeImport {
	return make(sourceTypes).imports(path, program)
}

func (sources sourceTypes) imports(path string, program *syntax.Program) map[string]analysis.TypeImport {
	result := make(map[string]analysis.TypeImport)
	if !strings.EqualFold(filepath.Ext(path), ".vx") {
		return result
	}
	baseURL := project.BaseURL(filepath.Dir(path))
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Import)
		if !ok || len(decl.Specifiers) == 0 {
			continue
		}
		specifier := decl.Path()
		if !strings.HasPrefix(specifier, "./") && !strings.HasPrefix(specifier, "../") {
			continue
		}
		target, err := resolve(path, specifier, baseURL, true)
		if err != nil {
			continue
		}
		definitions := sources.program(target)
		if definitions == nil {
			continue
		}
		locals, exports := sourceTypeDeclarations(definitions, strings.EqualFold(filepath.Ext(target), ".vx"))
		for _, name := range decl.Specifiers {
			if found := exports[name.Imported.Name]; found != nil {
				result[name.BoundName().Name] = analysis.TypeImport{Declaration: found, Siblings: locals}
			}
		}
	}
	return result
}

func (sources sourceTypes) program(path string) *syntax.Program {
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".vx" && ext != ".ts" && ext != ".tsx" {
		return nil
	}
	key := moduleIdentity(path)
	if program, cached := sources[key]; cached {
		return program
	}
	var program *syntax.Program
	if source, err := os.ReadFile(path); err == nil {
		program, _ = syntax.Parse(string(source), lexer.Options{TypeScript: ext != ".vx", JSX: ext != ".ts"})
	}
	sources[key] = program
	return program
}

func sourceTypeDeclarations(program *syntax.Program, implicitExports bool) ([]syntax.Node, map[string]syntax.Node) {
	var locals []syntax.Node
	exports := make(map[string]syntax.Node)
	for _, statement := range program.Body {
		decl, explicit := statement.(*syntax.Export)
		if explicit {
			statement = decl.Declaration
		}
		var name string
		switch node := statement.(type) {
		case *syntax.TypeAlias:
			name = node.Name.Name
		case *syntax.Interface:
			name = node.Name.Name
		default:
			continue
		}
		locals = append(locals, statement)
		if explicit && !decl.Default || implicitExports && !explicit {
			exports[name] = statement
		}
	}
	return locals, exports
}
