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

type declarationSources map[string]*syntax.Program

// DeclarationImports loads imported declarations for a single-file build.
func DeclarationImports(path string, program *syntax.Program) (map[string]analysis.ImportedType, map[string]analysis.TypeImport) {
	if !strings.EqualFold(filepath.Ext(path), ".vx") {
		return nil, nil
	}
	sources := make(declarationSources)
	values := make(map[string]analysis.ImportedType)
	types := make(map[string]analysis.TypeImport)
	baseURL := project.BaseURL(filepath.Dir(path))
	for _, statement := range program.Body {
		if decl, ok := statement.(*syntax.Import); ok {
			sources.addImports(path, baseURL, decl, values, types)
		}
	}
	return values, types
}

func (sources declarationSources) addImports(path, baseURL string, decl *syntax.Import, values map[string]analysis.ImportedType, types map[string]analysis.TypeImport) {
	if !strings.EqualFold(filepath.Ext(path), ".vx") || len(decl.Specifiers) == 0 {
		return
	}
	specifier := decl.Path()
	if isNodeBuiltin(specifier) {
		return
	}
	target, err := resolve(path, specifier, baseURL, true)
	if err != nil {
		return
	}
	if definitions := sources.program(target); definitions != nil {
		locals, exports := sourceTypeDeclarations(definitions, strings.EqualFold(filepath.Ext(target), ".vx"))
		for _, name := range decl.Specifiers {
			if found := exports[name.Imported.Name]; found != nil {
				types[name.BoundName().Name] = analysis.TypeImport{Declaration: found, Siblings: locals}
			}
		}
		return
	}
	if target != "" || strings.HasPrefix(specifier, ".") || filepath.IsAbs(specifier) {
		return
	}
	entry := findPackageEntry(path, specifier, resolvePackageDeclaration)
	if entry == "" {
		return
	}
	for _, name := range decl.Specifiers {
		found := sources.exportedDeclaration(entry, name.Imported.Name, make(map[declarationKey]bool))
		switch node := found.node.(type) {
		case *syntax.TypeAlias, *syntax.Interface:
			locals, _ := sourceTypeDeclarations(found.program, false)
			types[name.BoundName().Name] = analysis.TypeImport{Declaration: node, Siblings: locals}
		case *syntax.Class:
			if !decl.TypeOnly && !name.TypeOnly && !found.typeOnly && isPublicClass(node) &&
				node.Name.Name == name.Imported.Name && node.Name.Name == name.BoundName().Name {
				values[node.Name.Name] = analysis.ImportedType{Class: true, Type: node.Name.Name}
			}
		}
	}
}

func (sources declarationSources) program(path string) *syntax.Program {
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".vx" && ext != ".ts" && ext != ".tsx" && ext != ".mts" && ext != ".cts" {
		return nil
	}
	key := moduleIdentity(path)
	if program, cached := sources[key]; cached {
		return program
	}
	var program *syntax.Program
	if source, err := os.ReadFile(path); err == nil {
		program, _ = syntax.Parse(string(source), lexer.Options{TypeScript: ext != ".vx", JSX: ext == ".vx" || ext == ".tsx"})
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
