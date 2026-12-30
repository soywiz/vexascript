package modulegraph

import (
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// ModuleSource identifies the source or declaration entry shown by editor
// navigation. The open program lookup includes documents not yet saved to disk.
func ModuleSource(importer, specifier string, openProgram func(string) (*syntax.Program, bool)) string {
	sources := newDeclarationSources()
	sources.openProgram = openProgram
	return sources.moduleSource(importer, specifier)
}

// LocalModuleResolver shares project settings for a workspace query. A local
// source cannot be reached through a package's external declaration entry.
func LocalModuleResolver(openProgram func(string) (*syntax.Program, bool)) func(string, string) string {
	sources := newDeclarationSources()
	sources.projectFiles = make(project.ProjectFiles)
	sources.openProgram = openProgram
	return func(importer, specifier string) string {
		return sources.resolveModuleSource(importer, specifier, false)
	}
}

type LocalExport struct {
	Path        string
	Name        *syntax.Identifier
	PublicAlias bool
}

// LocalExportSource follows unambiguous project re-exports. Definitions
// follow aliases to the original, references stop at the public spelling.
func LocalExportSource(importer, specifier, name string, preserveAliases bool, openProgram func(string) (*syntax.Program, bool)) LocalExport {
	sources := newDeclarationSources()
	sources.openProgram = openProgram
	sources.preserveAliases = preserveAliases
	entry := sources.resolveModuleSource(importer, specifier, false)
	if filepath.Ext(entry) != ".vx" {
		return LocalExport{}
	}
	found := sources.exportedDeclaration(entry, name, make(map[declarationKey]bool))
	if filepath.Ext(found.path) != ".vx" {
		return LocalExport{}
	}
	if binding, ok := found.node.(*syntax.ExportBinding); ok {
		return LocalExport{Path: found.path, Name: binding.Exported, PublicAlias: true}
	}
	id, _ := found.location.(*syntax.Identifier)
	if id == nil {
		return LocalExport{}
	}
	return LocalExport{Path: found.path, Name: id}
}

// ImportedDefinition follows the project declaration graph to the defining name.
func ImportedDefinition(importer, specifier, name string, openProgram func(string) (*syntax.Program, bool)) (string, syntax.Node) {
	return importedDefinition(importer, specifier, name, false, openProgram)
}

// NamespaceMemberDefinition uses the declaration range for members of ambient module objects.
func NamespaceMemberDefinition(importer, specifier, name string, openProgram func(string) (*syntax.Program, bool)) (string, syntax.Node) {
	return importedDefinition(importer, specifier, name, true, openProgram)
}

func importedDefinition(importer, specifier, name string, namespace bool, openProgram func(string) (*syntax.Program, bool)) (string, syntax.Node) {
	sources := newDeclarationSources()
	sources.navigation = true
	sources.openProgram = openProgram
	if sources.importPaths(importer).Mappings[specifier] == "" {
		if path, node := sources.projectAmbientTypes(importer).moduleLocation(specifier, name, namespace); node != nil {
			return path, node
		}
	}
	entry := sources.declarationEntry(importer, specifier)
	found := sources.exportedDeclaration(entry, name, make(map[declarationKey]bool))
	return found.path, found.location
}

// ImportedTypeMemberDefinition resolves a possibly nested export in a type annotation.
func ImportedTypeMemberDefinition(importer, specifier string, members []string, openProgram func(string) (*syntax.Program, bool)) (string, syntax.Node) {
	if len(members) == 0 {
		return "", nil
	}
	sources := newDeclarationSources()
	sources.navigation = true
	sources.openProgram = openProgram
	entry := sources.declarationEntry(importer, specifier)
	visiting := make(map[declarationKey]bool)
	found := sources.exportedDeclaration(entry, members[0], visiting)
	for _, member := range members[1:] {
		if found.namespace != "" {
			found = sources.exportedDeclaration(found.namespace, member, visiting)
			continue
		}
		program := found.namespaceBody
		if namespace, ok := found.node.(*syntax.Namespace); ok {
			program = &syntax.Program{Body: namespace.Body.Body}
		}
		if program == nil {
			return "", nil
		}
		found = nestedDeclaration(exportedDeclaration{path: found.path, program: program}, member)
	}
	if found.location == found.node {
		if name := declarationIdentifier(found.node); name != nil {
			found.location = name
		}
	}
	return found.path, found.location
}

func (sources *declarationSources) navigationEntry(importer, specifier string) string {
	target := sources.moduleSource(importer, specifier)
	if strings.HasPrefix(specifier, ".") && filepath.Ext(target) != ".vx" {
		if declared := declarationFile(importerPath(importer, specifier)); declared != "" {
			return declared
		}
	}
	return target
}

func (sources *declarationSources) moduleSource(importer, specifier string) string {
	return sources.resolveModuleSource(importer, specifier, true)
}

func (sources *declarationSources) resolveModuleSource(importer, specifier string, packages bool) string {
	paths := sources.importPaths(importer)
	exists := sources.moduleLookup()
	if mapped := paths.Mappings[specifier]; mapped != "" {
		if path := exists.file(mapped); path != "" {
			return path
		}
	}
	if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") || filepath.IsAbs(specifier) {
		return exists.path(importerPath(importer, specifier))
	}
	if paths.BaseURL != "" && paths.Mappings[specifier] == "" && !IsNodeBuiltin(specifier) {
		if path := exists.path(filepath.Join(paths.BaseURL, filepath.FromSlash(specifier))); path != "" {
			return path
		}
	}
	if packages {
		return resolveNodeModulesTypingsPath(importer, specifier)
	}
	return ""
}

func importerPath(importer, specifier string) string {
	path := filepath.FromSlash(specifier)
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(importer), path)
	}
	return filepath.Clean(path)
}

func (sources *declarationSources) moduleLookup() moduleLookup {
	if sources.openProgram == nil {
		return regularFile
	}
	return func(path string) bool {
		// Looking up a missing candidate also records the dependency, so
		// opening it later can invalidate a previously selected sibling.
		switch strings.ToLower(filepath.Ext(path)) {
		case ".vx", ".ts", ".tsx":
			if program, open := sources.openProgram(path); open && program != nil {
				return true
			}
		}
		return regularFile(path)
	}
}
