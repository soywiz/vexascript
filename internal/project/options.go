// Package project discovers compiler options from the nearest project files.
package project

import (
	"encoding/json"
	"os"
	"path/filepath"
)

type Options struct {
	OutDir             string
	JSXFactory         *string
	JSXFragmentFactory *string
	BaseURL            *string `json:"baseUrl"`
}

func NearestCompilerOptions(root, filename string) (Options, string) {
	for directory := root; ; directory = filepath.Dir(directory) {
		data, err := os.ReadFile(filepath.Join(directory, filename))
		if err == nil {
			var config *struct{ CompilerOptions Options }
			if json.Unmarshal(data, &config) == nil && config != nil {
				return config.CompilerOptions, directory
			}
		}
		if directory == filepath.Dir(directory) {
			return Options{}, ""
		}
	}
}

func BaseURL(root string) string {
	for _, file := range []string{"vexascript.json", "tsconfig.json"} {
		options, directory := NearestCompilerOptions(root, file)
		if options.BaseURL == nil {
			continue
		}
		if *options.BaseURL == "" {
			return ""
		}
		if filepath.IsAbs(*options.BaseURL) {
			return filepath.Clean(*options.BaseURL)
		}
		return filepath.Join(directory, *options.BaseURL)
	}
	return ""
}
