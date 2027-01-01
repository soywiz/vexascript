package modulegraph

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/project"
)

func Resolve(importer, specifier string) (string, error) {
	return resolve(importer, specifier, project.ResolveImportPaths(filepath.Dir(importer)), false)
}

func resolve(importer, specifier string, paths project.ImportPaths, nodeExternals bool) (string, error) {
	return moduleLookup(regularFile).resolve(importer, specifier, paths, nodeExternals)
}

func (exists moduleLookup) resolve(importer, specifier string, paths project.ImportPaths, nodeExternals bool) (string, error) {
	if target := exists.mappedModulePath(specifier, paths); target != "" {
		return target, nil
	}
	if IsNodeBuiltin(specifier) {
		return "", nil
	}
	asset := strings.HasSuffix(specifier, "?text")
	relative := filepath.FromSlash(strings.TrimSuffix(specifier, "?text"))
	if !filepath.IsAbs(relative) && !strings.HasPrefix(specifier, "./") && !strings.HasPrefix(specifier, "../") {
		if paths.BaseURL != "" && paths.Mappings[filepath.ToSlash(relative)] == "" {
			if path := exists.path(filepath.Join(paths.BaseURL, relative)); path != "" {
				return path, nil
			}
		}
		if nodeExternals && !asset {
			return "", nil
		}
		if path := resolvePackage(importer, strings.TrimSuffix(specifier, "?text")); path != "" {
			return path, nil
		}
		return "", fmt.Errorf("Unable to resolve %q imported by %q", specifier, filepath.ToSlash(importer))
	}
	path := relative
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(importer), relative)
	}
	if target := exists.path(path); target != "" {
		if asset {
			return target, nil
		}
		switch strings.ToLower(filepath.Ext(target)) {
		case ".vx", ".ts", ".tsx", ".json", ".txt", ".css":
			return target, nil
		case ".js", ".cjs", ".mjs":
			if nodeExternals {
				return "", nil
			}
			return target, nil
		}
		return "", fmt.Errorf("Unsupported bundled source %q", specifier)
	}
	return "", fmt.Errorf("Unable to resolve %q imported by %q", specifier, filepath.ToSlash(importer))
}

func (exists moduleLookup) mappedModulePath(specifier string, paths project.ImportPaths) string {
	name, text := strings.CutSuffix(specifier, "?text")
	mapped := paths.Mappings[name]
	if mapped == "" {
		return ""
	}
	if text {
		if regularFile(mapped) {
			return mapped
		}
		return ""
	}
	target := exists.file(mapped)
	switch strings.ToLower(filepath.Ext(target)) {
	case ".vx", ".ts", ".tsx":
		return target
	case ".txt", ".json", ".css":
		if strings.HasPrefix(specifier, ".") {
			return target
		}
	}
	return ""
}

func (sources *declarationSources) resolveDeclarationImport(path, specifier string, paths project.ImportPaths) (string, bool) {
	target, err := sources.moduleLookup().resolve(path, specifier, paths, true)
	if err != nil {
		if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") {
			return declarationFile(importerPath(path, specifier)), false
		}
		return "", false
	}
	packageImport := target == "" && !strings.HasPrefix(specifier, ".") && !filepath.IsAbs(specifier)
	if packageImport {
		return resolveNodeModulesTypingsPath(path, specifier), true
	}
	return target, false
}
