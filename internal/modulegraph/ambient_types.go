package modulegraph

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

var declarationReferences = regexp.MustCompile(`(?m)^\s*///\s*<reference\s+path\s*=\s*["']([^"']+)["'][^\r\n]*>`)

func (sources *declarationSources) projectAmbient(importer string) []syntax.Node {
	directory := filepath.Dir(importer)
	if declarations, found := sources.projectGlobals[directory]; found {
		return declarations
	}
	var declarations []syntax.Node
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
			loaded = collectAmbientDeclarations(path, make(map[string]bool))
			sources.ambient[key] = loaded
		}
		declarations = append(declarations, loaded...)
	}
	sources.projectGlobals[directory] = declarations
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

func collectAmbientDeclarations(file string, seen map[string]bool) []syntax.Node {
	key := moduleIdentity(file)
	if seen[key] {
		return nil
	}
	seen[key] = true
	content, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	var declarations []syntax.Node
	for _, match := range declarationReferences.FindAllSubmatch(content, -1) {
		reference := filepath.FromSlash(string(match[1]))
		if !filepath.IsAbs(reference) {
			reference = filepath.Join(filepath.Dir(file), reference)
		}
		declarations = append(declarations, collectAmbientDeclarations(reference, seen)...)
	}
	if program := syntax.ParseDeclarations(string(content)); program != nil {
		for _, statement := range program.Body {
			if namespace, ok := statement.(*syntax.Namespace); ok && namespace.ExternalModule != nil {
				for _, member := range namespace.Body.Body {
					declarations = append(declarations, globalStatements(member)...)
				}
			} else if global := globalStatements(statement); global != nil {
				declarations = append(declarations, global...)
			} else if _, imported := statement.(*syntax.Import); !imported {
				declarations = append(declarations, statement)
			}
		}
	}
	return declarations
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
