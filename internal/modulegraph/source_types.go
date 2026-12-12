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
	if !strings.EqualFold(filepath.Ext(path), ".vx") || decl.SideEffectOnly {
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
	entry := target
	packageImport := target == "" && !strings.HasPrefix(specifier, ".") && !filepath.IsAbs(specifier)
	if packageImport {
		entry = findPackageEntry(path, specifier, resolvePackageDeclaration)
	}
	if entry == "" {
		return
	}
	if decl.NamespaceImport != nil {
		types[decl.NamespaceImport.Name] = sources.typeImport(exportedDeclaration{namespace: entry})
	}
	if decl.DefaultImport != nil {
		found := sources.exportedDeclaration(entry, "default", make(map[declarationKey]bool))
		if declared := sources.typeImport(found); declared.Declaration != nil || declared.Namespace != nil {
			types[decl.DefaultImport.Name] = declared
		}
	}
	for _, name := range decl.Specifiers {
		found := sources.exportedDeclaration(entry, name.Imported.Name, make(map[declarationKey]bool))
		if declared := sources.typeImport(found); declared.Declaration != nil || declared.Namespace != nil {
			types[name.BoundName().Name] = declared
		}
		if node, ok := found.node.(*syntax.Class); ok && packageImport {
			if !decl.TypeOnly && !name.TypeOnly && !found.typeOnly && isPublicClass(node) &&
				node.Name.Name == name.Imported.Name && node.Name.Name == name.BoundName().Name {
				values[node.Name.Name] = analysis.ImportedType{Class: true, Type: node.Name.Name}
			}
		}
	}
}

func (sources declarationSources) typeImport(found exportedDeclaration) analysis.TypeImport {
	if found.namespace != "" {
		return analysis.TypeImport{Namespace: func(name string) analysis.TypeImport {
			return sources.typeImport(sources.exportedDeclaration(found.namespace, name, make(map[declarationKey]bool)))
		}}
	}
	switch found.node.(type) {
	case *syntax.TypeAlias, *syntax.Interface, *syntax.Function:
		return analysis.TypeImport{
			Declaration: found.node,
			Siblings:    sourceTypeDeclarations(found.program),
			Lookup: func(name string) analysis.TypeImport {
				return sources.typeImport(sources.localDeclaration(found.path, found.program, name, make(map[declarationKey]bool)))
			},
		}
	}
	return analysis.TypeImport{}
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

func sourceTypeDeclarations(program *syntax.Program) []syntax.Node {
	var locals []syntax.Node
	for _, statement := range program.Body {
		if decl, explicit := statement.(*syntax.Export); explicit {
			statement = decl.Declaration
		}
		switch statement.(type) {
		case *syntax.TypeAlias, *syntax.Interface:
			locals = append(locals, statement)
		}
	}
	return locals
}
