// Package project discovers compiler options from the nearest project files.
package project

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type Options struct {
	OutDir                 string
	ExperimentalDecorators *bool
	EmitDecoratorMetadata  *bool
	JSXFactory             *string
	JSXFragmentFactory     *string
	JSXImportSource        *string
	BaseURL                *string `json:"baseUrl"`
	Types                  json.RawMessage
	Lib                    json.RawMessage
}

type EmitOptions struct {
	ExperimentalDecorators bool
	EmitDecoratorMetadata  bool
	Factory                string
	Fragment               string
	ImportSource           string
}

func ResolveEmitOptions(root string) EmitOptions {
	vexa, _ := NearestCompilerOptions(root, "vexascript.json")
	ts, _ := NearestCompilerOptions(root, "tsconfig.json")
	option := func(primary, fallback *string) string {
		if primary != nil {
			return *primary
		}
		if fallback != nil {
			return *fallback
		}
		return ""
	}
	factory := option(vexa.JSXFactory, ts.JSXFactory)
	fragment := option(vexa.JSXFragmentFactory, ts.JSXFragmentFactory)
	importSource := option(vexa.JSXImportSource, ts.JSXImportSource)
	flag := func(primary, fallback *bool) bool {
		if primary != nil {
			return *primary
		}
		return fallback != nil && *fallback
	}
	options := EmitOptions{
		Factory: factory, Fragment: fragment,
		ExperimentalDecorators: flag(vexa.ExperimentalDecorators, ts.ExperimentalDecorators),
		EmitDecoratorMetadata:  flag(vexa.EmitDecoratorMetadata, ts.EmitDecoratorMetadata),
	}
	if factory == "" && fragment == "" && importSource == "preact" {
		options.Factory, options.Fragment, options.ImportSource = "__vexaJsxFactory", "__vexaJsxFragment", importSource
	}
	return options
}

func TypePackages(root string) []string {
	options, _ := NearestCompilerOptions(root, "vexascript.json")
	if options.Types == nil {
		options, _ = NearestCompilerOptions(root, "tsconfig.json")
	}
	var configured []any
	if json.Unmarshal(options.Types, &configured) != nil {
		return nil
	}
	var packages []string
	for _, entry := range configured {
		if name, ok := entry.(string); ok && name != "" {
			packages = append(packages, name)
		}
	}
	return packages
}

func HasDOMLibrary(root string) bool {
	options, _ := NearestCompilerOptions(root, "vexascript.json")
	if options.Lib == nil {
		options, _ = NearestCompilerOptions(root, "tsconfig.json")
	}
	var libraries []any
	if json.Unmarshal(options.Lib, &libraries) != nil {
		return false
	}
	for _, entry := range libraries {
		if library, ok := entry.(string); ok && strings.EqualFold(library, "dom") {
			return true
		}
	}
	return false
}

type projectOptions struct {
	CompilerOptions Options
	ImportMappings  any
	Imports         any
	CanonicalSyntax any
	GlobalSymbols   any
}

func nearestOptions(root, filename string) (projectOptions, string) {
	for directory := root; ; directory = filepath.Dir(directory) {
		data, err := os.ReadFile(filepath.Join(directory, filename))
		if err == nil {
			var config *projectOptions
			if json.Unmarshal(data, &config) == nil && config != nil {
				return *config, directory
			}
		}
		if directory == filepath.Dir(directory) {
			return projectOptions{}, ""
		}
	}
}

func NearestCompilerOptions(root, filename string) (Options, string) {
	options, directory := nearestOptions(root, filename)
	return options.CompilerOptions, directory
}

func FunctionDeclaration(root string) string {
	options, _ := nearestOptions(root, "vexascript.json")
	canonical, _ := options.CanonicalSyntax.(map[string]any)
	name, _ := canonical["functionDeclaration"].(string)
	switch name {
	case "fn", "fun", "func", "function":
		return name
	default:
		return "func"
	}
}

func ImmutableDeclaration(root string) string {
	options, _ := nearestOptions(root, "vexascript.json")
	canonical, _ := options.CanonicalSyntax.(map[string]any)
	if canonical["immutableDeclaration"] == "val" {
		return "val"
	}
	return "const"
}

type ImportPaths struct {
	BaseURL  string
	Mappings map[string]string
}

func ResolveImportPaths(root string) ImportPaths {
	vexa, vexaDir := nearestOptions(root, "vexascript.json")
	rawMappings := vexa.ImportMappings
	if rawMappings == nil {
		rawMappings = vexa.Imports
	}
	var result ImportPaths
	if mappings, ok := rawMappings.(map[string]any); ok {
		result.Mappings = make(map[string]string, len(mappings))
		for name, entry := range mappings {
			if target, ok := entry.(string); ok && name != "" {
				result.Mappings[name] = absolutePath(vexaDir, target)
			}
		}
	}
	options, directory := vexa.CompilerOptions, vexaDir
	if options.BaseURL == nil {
		options, directory = NearestCompilerOptions(root, "tsconfig.json")
	}
	if options.BaseURL != nil && *options.BaseURL != "" {
		result.BaseURL = absolutePath(directory, *options.BaseURL)
	}
	return result
}

func absolutePath(root, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(root, path)
}
