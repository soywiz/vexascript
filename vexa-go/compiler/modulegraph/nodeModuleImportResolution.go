package modulegraph

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type packageManifest struct {
	Exports any
	Module  string
	Main    string
	Types   string
	Typings string
}

func readPackageManifest(directory string) packageManifest {
	content, err := os.ReadFile(filepath.Join(directory, "package.json"))
	if err != nil {
		return packageManifest{}
	}
	var pkg packageManifest
	if json.Unmarshal(content, &pkg) != nil {
		return packageManifest{}
	}
	return pkg
}

func exportTarget(value any) string {
	switch value := value.(type) {
	case string:
		return value
	case map[string]any:
		for _, condition := range []string{"import", "default", "require", "node"} {
			if target := exportTarget(value[condition]); target != "" {
				return target
			}
		}
	}
	return ""
}

func resolvePackage(importer, specifier string) string {
	return findPackageEntry(importer, specifier, resolvePackageAt)
}

func findPackageEntry(importer, specifier string, resolve func(root, subpath string) string) string {
	parts := strings.Split(specifier, "/")
	nameSize := 1
	if strings.HasPrefix(specifier, "@") {
		nameSize++
	}
	if len(parts) < nameSize || !filepath.IsLocal(filepath.FromSlash(specifier)) {
		return ""
	}
	name := filepath.Join(parts[:nameSize]...)
	subpath := strings.Join(parts[nameSize:], "/")
	for directory := filepath.Dir(importer); ; directory = filepath.Dir(directory) {
		nodeModules := filepath.Join(directory, "node_modules")
		if resolved := resolve(filepath.Join(nodeModules, name), subpath); resolved != "" {
			return resolved
		}
		store := filepath.Join(nodeModules, ".pnpm")
		if entries, err := os.ReadDir(store); err == nil {
			for _, entry := range entries {
				if entry.IsDir() {
					root := filepath.Join(store, entry.Name(), "node_modules", name)
					if resolved := resolve(root, subpath); resolved != "" {
						return resolved
					}
				}
			}
		}
		if parent := filepath.Dir(directory); parent == directory {
			return ""
		}
	}
}

func resolvePackageAt(root, subpath string) string {
	if subpath == "" {
		return asModulePath(root)
	}
	if exports, ok := readPackageManifest(root).Exports.(map[string]any); ok {
		if path := exportTarget(exports["./"+subpath]); path != "" {
			if resolved := asModulePath(filepath.Join(root, filepath.FromSlash(path))); resolved != "" {
				return resolved
			}
		}
	}
	return asModulePath(filepath.Join(root, filepath.FromSlash(subpath)))
}
