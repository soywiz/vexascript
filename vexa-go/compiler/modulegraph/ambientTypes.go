package modulegraph

import (
	"bytes"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var declarationReferences = regexp.MustCompile(`(?m)^\s*///\s*<reference\s+path\s*=\s*["']([^"']+)["'][^\r\n]*>`)

type ambientDeclarations struct {
	globals []syntax.Node
	modules map[string]*syntax.Program
	origins map[syntax.Node]string
	scopes  map[syntax.Node]*syntax.Program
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
		if !ok {
			continue
		}
		if exported.Assignment {
			if found := declarations.exportAssignmentMember(path, program, exported, name, visiting); found.exists() {
				return found
			}
		}
		if exported.From == nil {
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

func (declarations ambientDeclarations) exportAssignmentMember(path string, program *syntax.Program, exported *syntax.Export, name string, visiting map[declarationKey]bool) exportedDeclaration {
	expression, ok := exported.Declaration.(*syntax.Expression)
	if !ok {
		return exportedDeclaration{}
	}
	target, ok := expression.Expression.(*syntax.Identifier)
	if !ok {
		return exportedDeclaration{}
	}
	for _, sibling := range program.Body {
		switch node := sibling.(type) {
		case *syntax.Import:
			if node.NamespaceImport != nil && node.NamespaceImport.Name == target.Name {
				return declarations.namedExport(path, node.Path(), name, visiting)
			}
		case *syntax.Variable:
			if id, ok := node.Name.(*syntax.Identifier); ok && id.Name == target.Name && node.TypeAnnotation != nil {
				if found := ambientInterfaceMember(path, program, node.TypeAnnotation.Name, name); found.exists() {
					return found
				}
			}
		}
		namespace, ok := sibling.(*syntax.Namespace)
		if !ok || len(namespace.Names) != 1 || namespace.Names[0].Name != target.Name {
			continue
		}
		nested := &syntax.Program{Body: namespace.Body.Body}
		found := nestedDeclaration(exportedDeclaration{path: path, program: nested}, name)
		if found.exists() {
			found.program = &syntax.Program{Body: slices.Concat(nested.Body, program.Body)}
			return found
		}
	}
	return exportedDeclaration{}
}

// A namespace merged with an exported value can declare its methods on
// the value's interface. Follow only the qualified annotation on that value.
func ambientInterfaceMember(path string, program *syntax.Program, annotation, name string) exportedDeclaration {
	owner := exportedDeclaration{path: path, program: program}
	for _, part := range strings.Split(annotation, ".") {
		found := nestedDeclaration(owner, part)
		switch node := found.node.(type) {
		case *syntax.Namespace:
			owner.program = &syntax.Program{Body: node.Body.Body}
		case *syntax.Interface:
			for _, member := range node.Members {
				switch field := member.(type) {
				case *syntax.InterfaceMethod:
					if field.Name.Name == name && !field.Computed {
						return exportedDeclaration{path: path, program: owner.program, node: field, location: field.Name}
					}
				case *syntax.InterfaceProperty:
					if field.Name.Name == name {
						return exportedDeclaration{path: path, program: owner.program, node: field, location: field.Name}
					}
				}
			}
			return exportedDeclaration{}
		default:
			return exportedDeclaration{}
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

func (sources *declarationSources) projectAmbientTypes(importer string) ambientDeclarations {
	directory := filepath.Dir(importer)
	if declarations, found := sources.projectTypes[directory]; found {
		return declarations
	}
	declarations := ambientDeclarations{origins: make(map[syntax.Node]string), scopes: make(map[syntax.Node]*syntax.Program)}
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
			loaded.scopes = make(map[syntax.Node]*syntax.Program)
			loaded.collect(path, make(map[string]bool))
			sources.ambient[key] = loaded
		}
		declarations.globals = append(declarations.globals, loaded.globals...)
		maps.Copy(declarations.origins, loaded.origins)
		maps.Copy(declarations.scopes, loaded.scopes)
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
	return packageDeclarationEntry(importer, entry)
}

func referencedPaths(path string, source []byte) []string {
	var paths []string
	if !bytes.Contains(source, []byte("<reference")) {
		return nil
	}
	for _, match := range declarationReferences.FindAllSubmatch(source, -1) {
		target := filepath.FromSlash(string(match[1]))
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(path), target)
		}
		paths = append(paths, target)
	}
	return paths
}

// A package entry can reference files containing global augmentations.
// Follow only the roots imported by this file. Exported module declarations
// remain in their lexical scope and must not become project globals.
func (sources *declarationSources) moduleAmbientTypes(path string, program *syntax.Program) ambientDeclarations {
	ambient := sources.projectAmbientTypes(path)
	seen := make(map[*syntax.Program]bool)
	var extra ambientDeclarations
	var visit func(string)
	visit = func(file string) {
		entry := sources.program(file)
		if entry == nil || seen[entry] {
			return
		}
		seen[entry] = true
		for _, reference := range sources.references[entry] {
			visit(reference)
		}
		for _, statement := range entry.Body {
			if globals := globalStatements(statement); len(globals) > 0 {
				if extra.origins == nil {
					extra.origins = make(map[syntax.Node]string)
					extra.scopes = make(map[syntax.Node]*syntax.Program)
				}
				extra.addScopedGlobals(file, entry, globals)
			}
		}
	}
	for _, statement := range program.Body {
		if decl, ok := statement.(*syntax.Import); ok {
			entry := sources.importEntries[declarationKey{filepath.Dir(path), decl.Path()}]
			if decl.SideEffectOnly && !IsNodeBuiltin(decl.Path()) {
				entry.path, entry.packageImport = sources.declarationImportEntry(path, decl.Path(), sources.importPaths(path))
			}
			if entry.packageImport && entry.path != "" {
				visit(entry.path)
			}
		}
	}
	return ambient.withGlobals(extra)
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
	for _, reference := range referencedPaths(file, content) {
		declarations.collect(reference, seen)
	}
	if program := syntax.ParseDeclarations(string(content)); program != nil {
		for _, statement := range program.Body {
			if namespace, ok := statement.(*syntax.Namespace); ok && namespace.ExternalModule != nil {
				name := namespace.ExternalModule.Value.(lexer.Text).String()
				body := &syntax.Program{Body: namespace.Body.Body}
				declarations.addModule(name, body.Body)
				for _, member := range body.Body {
					declarations.origins[member] = file
					declarations.addScopedGlobals(file, body, globalStatements(member))
				}
			} else if global := globalStatements(statement); global != nil {
				declarations.addScopedGlobals(file, program, global)
			} else if _, imported := statement.(*syntax.Import); !imported {
				declarations.addScopedGlobals(file, program, []syntax.Node{statement})
			}
		}
	}
}

func (declarations *ambientDeclarations) addScopedGlobals(file string, program *syntax.Program, statements []syntax.Node) {
	declarations.addGlobals(file, statements)
	for _, statement := range statements {
		declarations.recordGlobalScope(file, program, statement)
	}
}

func (declarations *ambientDeclarations) recordGlobalScope(file string, program *syntax.Program, statement syntax.Node) {
	declarations.scopes[statement] = program
	switch statement := statement.(type) {
	case *syntax.Interface:
		// Reopened interfaces can have imports relative to different files.
		for _, member := range statement.Members {
			declarations.scopes[member] = program
			declarations.origins[member] = file
		}
		for _, parent := range statement.ExtendsTypes {
			declarations.scopes[parent] = program
			declarations.origins[parent] = file
		}
	case *syntax.Variable:
		for _, declarator := range statement.Declarators() {
			declarations.scopes[declarator] = program
			declarations.origins[declarator] = file
		}
	case *syntax.Namespace:
		for _, member := range statement.Body.Body {
			declarations.recordGlobalScope(file, program, member)
		}
	case *syntax.Export:
		if statement.Declaration != nil {
			declarations.recordGlobalScope(file, program, statement.Declaration)
		}
	}
}

func (sources *declarationSources) ambientTypeImports(declarations ambientDeclarations) func(syntax.Node) analysis.TypeImport {
	requestRank := sources.requestRank
	byScope := make(map[*syntax.Program]analysis.TypeImport)
	return func(node syntax.Node) analysis.TypeImport {
		defer sources.lockDuringParallelChecking()()
		program := declarations.scopes[node]
		if program == nil {
			return analysis.TypeImport{}
		}
		if types, loaded := byScope[program]; loaded {
			return types
		}
		types := make(map[string]analysis.TypeImport)
		for _, statement := range program.Body {
			if imported, ok := statement.(*syntax.Import); ok {
				sources.addAmbientImportsAt(declarations.origins[node], declarations, imported, nil, types, false, requestRank)
			}
		}
		path := declarations.origins[node]
		lookup := sources.typeLookup(exportedDeclaration{path: path, program: program}, requestRank)
		result := analysis.TypeImport{
			LookupTypeModule: sources.typeModulesAt(path, requestRank),
			Lookup: func(name string) analysis.TypeImport {
				if imported, ok := types[name]; ok {
					return imported
				}
				return lookup(name)
			},
		}
		byScope[program] = result
		return result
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
