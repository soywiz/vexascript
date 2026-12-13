package modulegraph

import (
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
}

func (declarations ambientDeclarations) module(name string) *syntax.Program {
	if program := declarations.modules[name]; program != nil {
		return program
	}
	if isNodeBuiltin(name) {
		if short, prefixed := strings.CutPrefix(name, "node:"); prefixed {
			return declarations.modules[short]
		}
		return declarations.modules["node:"+name]
	}
	return nil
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
	var declarations ambientDeclarations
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
			loaded.collect(path, make(map[string]bool))
			sources.ambient[key] = loaded
		}
		declarations.globals = append(declarations.globals, loaded.globals...)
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
					declarations.globals = append(declarations.globals, globalStatements(member)...)
				}
			} else if global := globalStatements(statement); global != nil {
				declarations.globals = append(declarations.globals, global...)
			} else if _, imported := statement.(*syntax.Import); !imported {
				declarations.globals = append(declarations.globals, statement)
			}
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
