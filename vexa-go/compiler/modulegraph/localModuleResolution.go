package modulegraph

import (
	"os"
	"path/filepath"
	"strings"
)

var moduleExtensions = []string{".vx", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".txt", ".css"}

// Source resolution tests disk and editor contents at each candidate
// before falling back to the next extension.
type moduleLookup func(string) bool

func (exists moduleLookup) file(path string) string {
	for _, extension := range moduleExtensions {
		if strings.HasSuffix(strings.ToLower(path), extension) {
			if exists(path) {
				return filepath.Clean(path)
			}
			return ""
		}
	}
	for _, extension := range moduleExtensions {
		if candidate := path + extension; exists(candidate) {
			return filepath.Clean(candidate)
		}
	}
	if exists(path) {
		return filepath.Clean(path)
	}
	return ""
}

func regularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func asModulePath(path string) string {
	return moduleLookup(regularFile).path(path)
}

func (exists moduleLookup) path(path string) string {
	if direct := exists.file(path); direct != "" {
		return direct
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return ""
	}
	pkg := readPackageManifest(path)
	rootExport := exportTarget(pkg.Exports)
	for _, entry := range []string{rootExport, pkg.Module, pkg.Main} {
		if entry != "" {
			if candidate := exists.file(filepath.Join(path, filepath.FromSlash(entry))); candidate != "" {
				return candidate
			}
		}
	}
	for _, name := range []string{"index.vx", "index.js", "index.mjs", "index.cjs", "index.json", "index.ts", "index.tsx"} {
		if candidate := filepath.Join(path, name); exists(candidate) {
			return filepath.Clean(candidate)
		}
	}
	return ""
}
