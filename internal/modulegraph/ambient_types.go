package modulegraph

import (
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

var declarationReferences = regexp.MustCompile(`(?m)^\s*///\s*<reference\s+path\s*=\s*["']([^"']+)["'][^\r\n]*>`)

type ambientDeclarations struct {
	globals []syntax.Node
	modules map[string]*syntax.Program
	origins map[syntax.Node]string
}

func (declarations ambientDeclarations) module(name string) *syntax.Program {
	if program := declarations.modules[name]; program != nil {
		return program
	}
	if IsNodeBuiltin(name) {
		if short, prefixed := strings.CutPrefix(name, "node:"); prefixed {
			return declarations.modules[short]
		}
		return declarations.modules["node:"+name]
	}
	return nil
}

func (declarations ambientDeclarations) namedExport(path, specifier, name string, visiting map[declarationKey]bool) exportedDeclaration {
	key := declarationKey{specifier, name}
	if visiting[key] {
		return exportedDeclaration{}
	}
	program := declarations.module(specifier)
	if program == nil {
		return exportedDeclaration{}
	}
	if found := nestedDeclaration(exportedDeclaration{path: path, program: program}, name); found.exists() {
		return found
	}
	visiting[key] = true
	defer delete(visiting, key)
	for _, statement := range program.Body {
		exported, ok := statement.(*syntax.Export)
		if !ok || exported.From == nil {
			continue
		}
		if exported.ExportAll {
			if found := declarations.namedExport(path, exported.Path(), name, visiting); found.exists() {
				return found
			}
		}
		if exported.Specifiers != nil {
			for _, binding := range *exported.Specifiers {
				if binding.Exported.Name == name {
					return declarations.namedExport(path, exported.Path(), binding.LocalName(), visiting)
				}
			}
		}
	}
	return exportedDeclaration{}
}

func (declarations ambientDeclarations) moduleLocation(specifier, symbol string, wholeDeclaration bool) (string, syntax.Node) {
	program := declarations.module(specifier)
	if program == nil {
		return "", nil
	}
	for _, statement := range program.Body {
		node := statement
		if exported, ok := statement.(*syntax.Export); ok {
			node = exported.Declaration
		}
		if name := declaredIdentifier(node, symbol); name != nil {
			if wholeDeclaration {
				return declarations.origins[statement], statement
			}
			return declarations.origins[statement], name
		}
	}
	return "", nil
}

func (declarations *ambientDeclarations) addModule(name string, body []syntax.Node) {
	if declarations.modules == nil {
		declarations.modules = make(map[string]*syntax.Program)
	}
	if program := declarations.modules[name]; program != nil {
		program.Body = append(program.Body, body...)
	} else {
		declarations.modules[name] = &syntax.Program{Body: append([]syntax.Node(nil), body...)}
	}
}

func (sources *declarationSources) projectAmbient(importer string) []syntax.Node {
	return sources.projectAmbientTypes(importer).globals
}

func (sources *declarationSources) projectAmbientTypes(importer string) ambientDeclarations {
	directory := filepath.Dir(importer)
	if declarations, found := sources.projectTypes[directory]; found {
		return declarations
	}
	declarations := ambientDeclarations{origins: make(map[syntax.Node]string)}
	seen := make(map[string]bool)
	for _, entry := range project.TypePackages(directory) {
		path := ambientEntry(importer, entry)
		if path == "" {
			continue
		}
		key := sources.identity(path)
		if seen[key] {
			continue
		}
		seen[key] = true
		loaded, known := sources.ambient[key]
		if !known {
			loaded.origins = make(map[syntax.Node]string)
			loaded.collect(path, make(map[string]bool))
			sources.ambient[key] = loaded
		}
		declarations.globals = append(declarations.globals, loaded.globals...)
		maps.Copy(declarations.origins, loaded.origins)
		for name, program := range loaded.modules {
			declarations.addModule(name, program.Body)
		}
	}
	sources.projectTypes[directory] = declarations
	return declarations
}

func ambientEntry(importer, entry string) string {
	if strings.HasPrefix(entry, ".") || strings.ContainsAny(entry, `/\`) || strings.HasSuffix(entry, ".d.ts") {
		path := filepath.FromSlash(entry)
		if !filepath.IsAbs(path) {
			path = filepath.Join(filepath.Dir(importer), path)
		}
		if regularFile(path) {
			return path
		}
		return ""
	}
	if path := findPackageEntry(importer, entry, resolvePackageDeclaration); path != "" {
		return path
	}
	return findPackageEntry(importer, "@types/"+entry, resolvePackageDeclaration)
}

func (declarations *ambientDeclarations) collect(file string, seen map[string]bool) {
	key := moduleIdentity(file)
	if seen[key] {
		return
	}
	seen[key] = true
	content, err := os.ReadFile(file)
	if err != nil {
		return
	}
	for _, match := range declarationReferences.FindAllSubmatch(content, -1) {
		reference := filepath.FromSlash(string(match[1]))
		if !filepath.IsAbs(reference) {
			reference = filepath.Join(filepath.Dir(file), reference)
		}
		declarations.collect(reference, seen)
	}
	if program := syntax.ParseDeclarations(string(content)); program != nil {
		for _, statement := range program.Body {
			if namespace, ok := statement.(*syntax.Namespace); ok && namespace.ExternalModule != nil {
				name := namespace.ExternalModule.Value.(lexer.Text).String()
				declarations.addModule(name, namespace.Body.Body)
				for _, member := range namespace.Body.Body {
					declarations.origins[member] = file
					declarations.addGlobals(file, globalStatements(member))
				}
			} else if global := globalStatements(statement); global != nil {
				declarations.addGlobals(file, global)
			} else if _, imported := statement.(*syntax.Import); !imported {
				declarations.addGlobals(file, []syntax.Node{statement})
			}
		}
	}
}

func (declarations *ambientDeclarations) addGlobals(file string, statements []syntax.Node) {
	declarations.globals = append(declarations.globals, statements...)
	for _, statement := range statements {
		declarations.recordOrigin(file, statement)
	}
}

func (declarations *ambientDeclarations) recordOrigin(file string, statement syntax.Node) {
	declarations.origins[statement] = file
	switch statement := statement.(type) {
	case *syntax.Export:
		if statement.Declaration != nil {
			declarations.recordOrigin(file, statement.Declaration)
		}
	case *syntax.Namespace:
		for _, member := range statement.Body.Body {
			declarations.recordOrigin(file, member)
		}
	}
}

func globalStatements(statement syntax.Node) []syntax.Node {
	switch node := statement.(type) {
	case *syntax.Namespace:
		if node.Global {
			return node.Body.Body
		}
	case *syntax.Expression:
		call, ok := node.Expression.(*syntax.Call)
		if ok && len(call.Args) == 1 {
			name, named := call.Callee.(*syntax.Identifier)
			arrow, arrowBody := call.Args[0].(*syntax.Arrow)
			if named && name.Name == "global" && arrowBody {
				if block, blockBody := arrow.Body.(*syntax.Block); blockBody {
					return block.Body
				}
			}
		}
	}
	return nil
}
