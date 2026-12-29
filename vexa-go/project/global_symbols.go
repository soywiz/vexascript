package project

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// GlobalSymbolOptions controls the source files available without imports.
type GlobalSymbolOptions struct {
	Paths  []string
	Assume bool
}

func ResolveGlobalSymbols(root string) GlobalSymbolOptions {
	config, directory := nearestOptions(root, "vexascript.json")
	var options GlobalSymbolOptions
	paths := config.GlobalSymbols
	if record, ok := paths.(map[string]any); ok {
		paths = record["paths"]
		if paths == nil {
			paths = record["files"]
		}
		if paths == nil {
			paths = record["include"]
		}
		options.Assume = record["emit"] == "assume"
	}
	if entries, ok := paths.([]any); ok {
		for _, entry := range entries {
			if name, ok := entry.(string); ok {
				options.Paths = append(options.Paths, absolutePath(directory, name))
			}
		}
	}
	return options
}

// SourceFiles gathers configured source files once, in path order.
func (options GlobalSymbolOptions) SourceFiles() []string {
	var files []string
	seen := make(map[string]bool)
	activeDirectories := make(map[string]bool)
	var visit func(path string)
	visit = func(path string) {
		if seen[path] {
			return
		}
		seen[path] = true
		info, err := os.Stat(path)
		if err != nil {
			return
		}
		if !info.IsDir() {
			if info.Mode().IsRegular() {
				switch strings.ToLower(filepath.Ext(path)) {
				case ".vx", ".ts", ".tsx":
					files = append(files, path)
				}
			}
			return
		}
		identity, err := filepath.EvalSymlinks(path)
		if err != nil || activeDirectories[identity] {
			return
		}
		activeDirectories[identity] = true
		defer delete(activeDirectories, identity)
		entries, err := os.ReadDir(path)
		if err != nil {
			return
		}
		for _, entry := range entries {
			name := entry.Name()
			if name != "node_modules" && !strings.HasPrefix(name, ".") {
				visit(filepath.Join(path, name))
			}
		}
	}
	for _, path := range options.Paths {
		visit(path)
	}
	slices.Sort(files)
	return files
}
