package modulegraph

import (
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

// ModuleSource identifies the source or declaration entry shown by editor
// navigation. The open program lookup includes documents not yet saved to disk.
func ModuleSource(importer, specifier string, openProgram func(string) (*syntax.Program, bool)) string {
	sources := newDeclarationSources()
	sources.openProgram = openProgram
	return sources.moduleSource(importer, specifier)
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
	if strings.HasPrefix(specifier, ".") {
		if declared := declarationFile(importerPath(importer, specifier)); declared != "" {
			return declared
		}
	}
	return sources.moduleSource(importer, specifier)
}

func (sources *declarationSources) moduleSource(importer, specifier string) string {
	paths := sources.importPaths(importer)
	relative := strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../")
	if mapped := paths.Mappings[specifier]; mapped != "" {
		if path := sources.editorSourceFile(mapped); path != "" {
			return path
		}
	} else if paths.BaseURL != "" && !relative && !filepath.IsAbs(specifier) {
		if path := sources.editorSourceFile(filepath.Join(paths.BaseURL, filepath.FromSlash(specifier))); path != "" {
			return path
		}
	}
	if path := sources.editorSourceFile(importerPath(importer, specifier)); path != "" {
		return path
	}
	if relative {
		return ""
	}
	return packageDeclarationEntry(importer, specifier)
}

func importerPath(importer, specifier string) string {
	path := filepath.FromSlash(specifier)
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(importer), path)
	}
	return filepath.Clean(path)
}

func editorSourceCandidates(path string) []string {
	sourceSuffixes := []string{".vx", ".ts", ".tsx", ".json", ".txt", ".css"}
	candidates := []string{path}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".vx", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".txt", ".css":
	default:
		candidates = candidates[:0]
		for _, suffix := range sourceSuffixes {
			candidates = append(candidates, path+suffix)
		}
		candidates = append(candidates, path)
	}
	return candidates
}

func (sources *declarationSources) editorSourceFile(path string) string {
	candidates := editorSourceCandidates(path)
	for _, candidate := range candidates {
		if regularFile(candidate) {
			return candidate
		}
	}
	return sources.openSourceFile(candidates)
}

func (sources *declarationSources) openSourceFile(candidates []string) string {
	if sources.openProgram != nil {
		for _, candidate := range candidates {
			if program, open := sources.openProgram(candidate); open && program != nil {
				return candidate
			}
		}
	}
	return ""
}
