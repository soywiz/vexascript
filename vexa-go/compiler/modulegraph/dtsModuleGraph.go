package modulegraph

import (
	"bytes"
	"path/filepath"
	"regexp"
	"strings"
)

var declarationReferences = regexp.MustCompile(`(?m)^\s*///\s*<reference\s+path\s*=\s*["']([^"']+)["']`)

func extractTripleSlashReferencePaths(path string, source []byte) []string {
	var paths []string
	if !bytes.Contains(source, []byte("<reference")) {
		return nil
	}
	seen := make(map[string]bool)
	for _, match := range declarationReferences.FindAllSubmatch(source, -1) {
		name := strings.TrimSpace(string(match[1]))
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		target := filepath.FromSlash(name)
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(path), target)
		}
		paths = append(paths, target)
	}
	return paths
}

func declarationFile(path string) string {
	extensions := []string{".d.ts", ".d.mts", ".d.cts"}
	switch filepath.Ext(path) {
	case ".mjs", ".mts":
		extensions = []string{".d.mts", ".d.ts", ".d.cts"}
	case ".cjs", ".cts":
		extensions = []string{".d.cts", ".d.ts", ".d.mts"}
	}
	for _, extension := range extensions {
		if strings.HasSuffix(path, extension) && regularFile(path) {
			return path
		}
	}
	base := path
	switch filepath.Ext(path) {
	case ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts":
		base = strings.TrimSuffix(path, filepath.Ext(path))
	}
	for _, base := range []string{base, filepath.Join(path, "index")} {
		for _, extension := range extensions {
			if candidate := base + extension; regularFile(candidate) {
				return candidate
			}
		}
	}
	return ""
}
