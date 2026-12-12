// Package modulegraph discovers local modules for the native compiler and editor.
package modulegraph

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

type Module struct {
	Path               string
	ID                 string
	Program            *syntax.Program
	Analysis           *analysis.Result
	Dependencies       []Dependency
	Assets             map[*syntax.Import]Asset
	ImportedExtensions map[string][]analysis.Extension
}

type Asset struct {
	Path string
	JSON json.RawMessage
	Text *string
}

type Dependency struct {
	Specifier    string
	Module       *Module
	NodeExternal bool
}

type Graph struct {
	Entry *Module
	// Dependencies precede their importers. IDs are assigned on discovery.
	Modules []*Module
}

type ReadModule func(string) (*syntax.Program, error)

type Options struct {
	NodeExternals bool
}

func Load(entry string, options Options, read ReadModule) (*Graph, error) {
	graph := &Graph{}
	modules := make(map[string]*Module)
	moduleIndex := 0

	var visit func(path, id string) (*Module, error)
	visit = func(path, id string) (*Module, error) {
		if module := modules[path]; module != nil {
			return module, nil
		}
		if id == "" {
			id = fmt.Sprintf("__vexa_module_%d", moduleIndex)
			moduleIndex++
		}
		program, err := read(path)
		if err != nil {
			return nil, err
		}
		module := &Module{Path: path, ID: id, Program: program}
		modules[path] = module
		seenSpecifiers := make(map[string]bool)
		for _, node := range program.Body {
			statement, ok := node.(*syntax.Import)
			if !ok || !statement.Runtime() {
				continue
			}
			specifier := statement.Path()
			dependencyPath, err := resolve(path, specifier, options.NodeExternals)
			if err != nil {
				return nil, err
			}
			if dependencyPath != "" && isAsset(specifier, dependencyPath) {
				if statement.DefaultImport == nil || len(statement.Specifiers) > 0 || statement.NamespaceImport != nil {
					return nil, fmt.Errorf("Asset module %q requires a default import", specifier)
				}
				asset, err := readAsset(dependencyPath, strings.HasSuffix(specifier, "?text"))
				if err != nil {
					return nil, err
				}
				if module.Assets == nil {
					module.Assets = make(map[*syntax.Import]Asset)
				}
				module.Assets[statement] = asset
				continue
			}
			if seenSpecifiers[specifier] {
				continue
			}
			seenSpecifiers[specifier] = true
			dependency := Dependency{
				Specifier:    specifier,
				NodeExternal: options.NodeExternals && dependencyPath == "" && !strings.HasPrefix(specifier, "node:"),
			}
			if dependencyPath != "" {
				dependency.Module, err = visit(dependencyPath, "")
				if err != nil {
					return nil, err
				}
			}
			module.Dependencies = append(module.Dependencies, dependency)
		}
		graph.Modules = append(graph.Modules, module)
		return module, nil
	}

	var err error
	graph.Entry, err = visit(entry, "__vexa_entry__")
	if err != nil {
		return nil, err
	}
	return graph, nil
}

func (g *Graph) Analyze() {
	exports := make(map[*Module]map[string]analysis.ImportedType, len(g.Modules))
	for _, module := range g.Modules {
		fromPath := make(map[string]*Module, len(module.Dependencies))
		for _, dependency := range module.Dependencies {
			fromPath[dependency.Specifier] = dependency.Module
		}
		imports := make(map[string]analysis.ImportedType)
		extensions := make(map[string][]analysis.Extension)
		var allExtensions []analysis.Extension
		for _, statement := range module.Program.Body {
			decl, ok := statement.(*syntax.Import)
			if !ok {
				continue
			}
			for _, specifier := range decl.Specifiers {
				target := fromPath[decl.Path()]
				if imported, found := exports[target][specifier.Imported.Name]; found {
					imports[specifier.BoundName().Name] = imported
				}
				if target != nil && target.Analysis != nil {
					for _, info := range target.Analysis.ExportedExtensions[specifier.Imported.Name] {
						info.Name = specifier.BoundName().Name
						extensions[info.Name] = append(extensions[info.Name], info)
						allExtensions = append(allExtensions, info)
					}
				}
			}
		}
		module.ImportedExtensions = extensions
		module.Analysis = analysis.Analyze(module.Program, analysis.Options{Imports: imports, Extensions: allExtensions})
		exports[module] = module.Analysis.ExportTypes(module.Program)
	}
}

func Resolve(importer, specifier string) (string, error) {
	return resolve(importer, specifier, false)
}

func resolve(importer, specifier string, nodeExternals bool) (string, error) {
	if strings.HasPrefix(specifier, "node:") {
		return "", nil
	}
	asset := strings.HasSuffix(specifier, "?text")
	relative := filepath.FromSlash(strings.TrimSuffix(specifier, "?text"))
	if !filepath.IsAbs(relative) && !strings.HasPrefix(specifier, "./") && !strings.HasPrefix(specifier, "../") {
		if nodeExternals && !asset {
			return "", nil
		}
		return "", fmt.Errorf("Package imports are still being ported to Go: %q", specifier)
	}
	path := relative
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(importer), relative)
	}
	candidates := []string{path, path + ".vx", path + ".ts", path + ".tsx",
		filepath.Join(path, "index.vx"), filepath.Join(path, "index.ts")}
	if nodeExternals && !asset {
		candidates = append(candidates, path+".js", filepath.Join(path, "index.js"))
	}
	for _, candidate := range candidates {
		stat, err := os.Stat(candidate)
		if err == nil && stat.Mode().IsRegular() {
			if asset {
				return filepath.Clean(candidate), nil
			}
			switch strings.ToLower(filepath.Ext(candidate)) {
			case ".vx", ".ts", ".tsx", ".json", ".txt":
				return filepath.Clean(candidate), nil
			case ".js", ".cjs", ".mjs":
				if nodeExternals {
					return "", nil
				}
			}
			return "", fmt.Errorf("Unsupported bundled source %q", specifier)
		}
	}
	return "", fmt.Errorf("Unable to resolve %q imported by %q", specifier, filepath.ToSlash(importer))
}

func isAsset(specifier, path string) bool {
	extension := strings.ToLower(filepath.Ext(path))
	return strings.HasSuffix(specifier, "?text") || extension == ".txt" || extension == ".json"
}

func readAsset(path string, text bool) (Asset, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return Asset{}, err
	}
	if text || strings.EqualFold(filepath.Ext(path), ".txt") {
		value := string(content)
		return Asset{Path: path, Text: &value}, nil
	}
	var encoded bytes.Buffer
	if err := json.Compact(&encoded, content); err != nil {
		return Asset{}, fmt.Errorf("Invalid JSON asset %s: %w", path, err)
	}
	return Asset{Path: path, JSON: encoded.Bytes()}, nil
}

func (g *Graph) Files() []string {
	files := make([]string, 0, len(g.Modules))
	for _, module := range g.Modules {
		files = append(files, module.Path)
		for _, asset := range module.Assets {
			files = append(files, asset.Path)
		}
	}
	return files
}

// Root finds the common directory used by bundle-relative filenames.
func (g *Graph) Root() string {
	if len(g.Modules) == 1 {
		return g.Modules[0].Path
	}
	root := filepath.Dir(g.Entry.Path)
	for _, module := range g.Modules {
		for {
			relative, err := filepath.Rel(root, module.Path)
			if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				break
			}
			parent := filepath.Dir(root)
			if root == parent {
				if runtime.GOOS == "windows" {
					return filepath.Dir(g.Entry.Path)
				}
				break
			}
			root = parent
		}
	}
	return root
}
