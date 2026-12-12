// Package jsbundle builds JavaScript modules from TypeScript using Go esbuild.
package jsbundle

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/evanw/esbuild/pkg/api"
)

type Options struct {
	Input       string
	Output      string
	Platform    string
	JSXFactory  string
	JSXFragment string
}

func Build(options Options) error {
	platform := api.PlatformBrowser
	switch options.Platform {
	case "node":
		platform = api.PlatformNode
	case "browser":
	default:
		return fmt.Errorf("Unsupported bundle platform %q. Supported platforms: browser, node", options.Platform)
	}
	output := api.Build(api.BuildOptions{
		EntryPoints: []string{options.Input},
		Outfile:     options.Output,
		Bundle:      true,
		Format:      api.FormatESModule,
		Platform:    platform,
		Target:      api.ESNext,
		Packages:    api.PackagesExternal,
		JSXFactory:  options.JSXFactory,
		JSXFragment: options.JSXFragment,
		Plugins:     []api.Plugin{textModules()},
		LogLevel:    api.LogLevelSilent,
	})
	if len(output.Errors) > 0 {
		return fmt.Errorf("%s", strings.TrimSpace(strings.Join(api.FormatMessages(output.Errors, api.FormatMessagesOptions{Kind: api.ErrorMessage}), "\n")))
	}
	if len(output.OutputFiles) != 1 {
		return fmt.Errorf("Expected one JavaScript output for %s", options.Input)
	}
	return os.WriteFile(options.Output, output.OutputFiles[0].Contents, 0o666)
}

func textModules() api.Plugin {
	const namespace = "vexa-text-module"
	return api.Plugin{
		Name: namespace,
		Setup: func(build api.PluginBuild) {
			build.OnResolve(api.OnResolveOptions{Filter: `\?text$`}, func(args api.OnResolveArgs) (api.OnResolveResult, error) {
				path := strings.TrimSuffix(args.Path, "?text")
				if !filepath.IsAbs(path) {
					path = filepath.Join(args.ResolveDir, path)
				}
				return api.OnResolveResult{Namespace: namespace, Path: path}, nil
			})
			build.OnLoad(api.OnLoadOptions{Filter: `.*`, Namespace: namespace}, func(args api.OnLoadArgs) (api.OnLoadResult, error) {
				asset, err := os.ReadFile(args.Path)
				if err != nil {
					return api.OnLoadResult{}, err
				}
				text := string(asset)
				return api.OnLoadResult{Contents: &text, Loader: api.LoaderText}, nil
			})
		},
	}
}
