package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"github.com/soywiz/vexascript/internal/devserver"
	"github.com/soywiz/vexascript/internal/jsemit"
)

func serve(args []string, out, errOut io.Writer) error {
	inputs, options, err := parseOptions(args, []option{
		{flag: "--bundle", takesValue: true},
		{flag: "--open"},
		{flag: "--port", takesValue: true, initial: "8080"},
		{flag: "--target", takesValue: true, initial: "optimized"},
		{flag: "--jsx-factory", takesValue: true},
		{flag: "--jsx-fragment-factory", takesValue: true},
		{flag: "--no-type-check"},
	})
	if err != nil {
		return err
	}
	root := "."
	if len(inputs) > 0 {
		root = inputs[0]
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return err
	}
	input := options["--bundle"]
	if input == "" {
		input, err = configuredEntrypoint(root)
		if err != nil {
			return fmt.Errorf("No bundle entrypoint provided. Pass --bundle <input> or add \"entrypoint\" to %s/vexascript.json", filepath.ToSlash(root))
		}
	} else if !filepath.IsAbs(input) {
		input = filepath.Join(root, input)
	}
	port, err := strconv.Atoi(options["--port"])
	if err != nil || port < 0 || port > 65535 {
		return fmt.Errorf("Invalid port %q", options["--port"])
	}
	mappings, err := serveMappings(root)
	if err != nil {
		return err
	}
	if err := ensureRuntimeDependencies(input, out, errOut); err != nil {
		return err
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	fmt.Fprintf(out, "Bundling %s...\n", filepath.ToSlash(input))
	return devserver.Listen(ctx, devserver.Options{
		Root: root, Entry: input, Port: port, Mappings: mappings,
		Bundle: func() (devserver.Bundle, error) {
			graph, warnings, err := compileGraph(input, options["--no-type-check"] != "true", errOut)
			if err != nil {
				return devserver.Bundle{}, err
			}
			printWarnings(errOut, warnings)
			return devserver.Bundle{Code: jsemit.Bundle(graph, false, compilerOptions(input, options)), Files: graph.Files()}, nil
		},
		OnListening: func(port int) {
			url := fmt.Sprintf("http://localhost:%d", port)
			fmt.Fprintf(out, "Serving at %s -- %s\n", url, filepath.ToSlash(root))
			if options["--open"] == "true" {
				go func() {
					if err := openBrowser(url); err != nil {
						fmt.Fprintf(errOut, "Unable to open %s in the default browser: %s\n", url, err)
					}
				}()
			}
		},
	})
}

func serveMappings(root string) ([]devserver.Mapping, error) {
	config, err := readProject(root)
	if err != nil {
		return nil, err
	}
	return parseServeMappings(root, config)
}

func parseServeMappings(root string, config projectConfig) ([]devserver.Mapping, error) {
	if len(config.ServeMappings) == 0 || string(config.ServeMappings) == "null" {
		return nil, nil
	}
	var entries []devserver.Mapping
	if config.ServeMappings[0] == '[' {
		if err := json.Unmarshal(config.ServeMappings, &entries); err != nil {
			return nil, err
		}
	} else {
		reader := json.NewDecoder(strings.NewReader(string(config.ServeMappings)))
		if _, err := reader.Token(); err != nil {
			return nil, err
		}
		for reader.More() {
			key, err := reader.Token()
			if err != nil {
				return nil, err
			}
			var destination string
			if err := reader.Decode(&destination); err != nil {
				return nil, err
			}
			entries = append(entries, devserver.Mapping{From: key.(string), To: destination})
		}
	}
	for i := range entries {
		if !filepath.IsAbs(entries[i].From) {
			entries[i].From = filepath.Join(root, entries[i].From)
		}
		entries[i].To = strings.Trim(entries[i].To, "/")
	}
	return entries, nil
}

func openBrowser(url string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", url).Run()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Run()
	default:
		return exec.Command("xdg-open", url).Run()
	}
}
