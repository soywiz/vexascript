package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/jsemit"
)

type projectConfig struct {
	Entrypoint      string
	OutDir          string
	CompilerOptions projectCompilerOptions
	ServeMappings   json.RawMessage
}

type projectCompilerOptions struct {
	OutDir             string
	JSXFactory         *string
	JSXFragmentFactory *string
}

func nearestCompilerOptions(root, filename string) projectCompilerOptions {
	for {
		data, err := os.ReadFile(filepath.Join(root, filename))
		if err == nil {
			var config *projectConfig
			if json.Unmarshal(data, &config) == nil && config != nil {
				return config.CompilerOptions
			}
		}
		parent := filepath.Dir(root)
		if parent == root {
			return projectCompilerOptions{}
		}
		root = parent
	}
}

func compilerOptions(input string, flags map[string]string) jsemit.Options {
	root := filepath.Dir(input)
	vexa := nearestCompilerOptions(root, "vexascript.json")
	ts := nearestCompilerOptions(root, "tsconfig.json")
	jsxOption := func(flag string, values ...*string) string {
		if option := flags[flag]; option != "" {
			return option
		}
		for _, option := range values {
			if option != nil {
				return *option
			}
		}
		return ""
	}
	return jsemit.Options{
		Conservative:       flags["--target"] == "conservative",
		JSXFactory:         jsxOption("--jsx-factory", vexa.JSXFactory, ts.JSXFactory),
		JSXFragmentFactory: jsxOption("--jsx-fragment-factory", vexa.JSXFragmentFactory, ts.JSXFragmentFactory),
	}
}

func readProject(root string) (projectConfig, error) {
	var project projectConfig
	config := filepath.Join(root, "vexascript.json")
	data, err := os.ReadFile(config)
	if errors.Is(err, os.ErrNotExist) {
		return project, nil
	}
	if err != nil {
		return project, err
	}
	if err := json.Unmarshal(data, &project); err != nil {
		return project, fmt.Errorf("read %s: %w", config, err)
	}
	return project, nil
}

func buildDirectory(root, output string, flags map[string]string, stdout, stderr io.Writer) error {
	project, err := readProject(root)
	if err != nil {
		return err
	}
	input, err := projectEntrypoint(root, project)
	if err != nil {
		return err
	}
	if output == "" {
		output = project.OutDir
		if output == "" {
			output = project.CompilerOptions.OutDir
		}
		if output == "" {
			output = "dist"
		}
		if !filepath.IsAbs(output) {
			output = filepath.Join(root, output)
		}
	}
	output, err = filepath.Abs(output)
	if err != nil {
		return err
	}
	if isWithin(output, root) {
		return fmt.Errorf("Build output directory must not contain the project root: %s", filepath.ToSlash(output))
	}
	graph, err := compileGraph(input, true, stderr)
	if err != nil {
		return compilationFailure(input, err)
	}
	mappings, err := parseServeMappings(root, project)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(output), 0o777); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(filepath.Dir(output), ".vexa-build-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	bundleName := strings.TrimSuffix(filepath.Base(input), filepath.Ext(input)) + ".js"
	if err := copyProjectFiles(root, stage, output, bundleName); err != nil {
		return err
	}
	for _, mapping := range mappings {
		if _, err := os.Stat(mapping.From); errors.Is(err, os.ErrNotExist) {
			continue
		}
		destination := filepath.Join(stage, filepath.FromSlash(mapping.To))
		if !isWithin(stage, destination) {
			return fmt.Errorf("Mapped output path escapes build directory: %s", mapping.To)
		}
		if err := copyAssets(mapping.From, destination, bundleName, output, stage); err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(stage, bundleName), []byte(jsemit.Bundle(graph, false, compilerOptions(input, flags))), 0o666); err != nil {
		return err
	}
	if err := replaceDirectory(stage, output); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "Built: %s -> %s\n", filepath.ToSlash(root), filepath.ToSlash(output))
	return err
}

func isWithin(root, child string) bool {
	relative, err := filepath.Rel(root, child)
	return err == nil && filepath.IsLocal(relative)
}

func copyProjectFiles(root, output, oldOutput, bundleName string) error {
	entries, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		source := filepath.Join(root, name)
		if slices.Contains([]string{"node_modules", ".git", "vexascript.json", "tsconfig.json"}, name) ||
			slices.Contains([]string{".vx", ".ts", ".tsx"}, strings.ToLower(filepath.Ext(name))) ||
			source == output || source == oldOutput {
			continue
		}
		if err := copyAssets(source, filepath.Join(output, name), bundleName, oldOutput, output); err != nil {
			return err
		}
	}
	return nil
}

func copyAssets(source, output, bundleName string, ignored ...string) error {
	return filepath.WalkDir(source, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		isDirectory := entry.IsDir()
		if slices.Contains(ignored, path) {
			if isDirectory {
				return filepath.SkipDir
			}
			return nil
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		target := filepath.Join(output, relative)
		if isDirectory {
			return os.MkdirAll(target, 0o777)
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if strings.EqualFold(filepath.Ext(path), ".html") {
			content = []byte(strings.ReplaceAll(string(content), "%VEXA_ENTRYPOINT%", bundleName))
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o777); err != nil {
			return err
		}
		return os.WriteFile(target, content, 0o666)
	})
}

func replaceDirectory(stage, destination string) error {
	if _, err := os.Lstat(destination); errors.Is(err, os.ErrNotExist) {
		return os.Rename(stage, destination)
	} else if err != nil {
		return err
	}
	backup, err := os.MkdirTemp(filepath.Dir(destination), ".vexa-previous-")
	if err != nil {
		return err
	}
	old := filepath.Join(backup, filepath.Base(destination))
	if err := os.Rename(destination, old); err != nil {
		_ = os.Remove(backup)
		return err
	}
	if err := os.Rename(stage, destination); err != nil {
		if restoreError := os.Rename(old, destination); restoreError != nil {
			return errors.Join(err, fmt.Errorf("could not restore previous build from %s: %w", old, restoreError))
		}
		_ = os.Remove(backup)
		return err
	}
	return os.RemoveAll(backup)
}
