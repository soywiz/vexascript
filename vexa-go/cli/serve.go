package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/soywiz/vexascript/vexa-go/cli/devserver"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/runtime/jsemit"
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
		_, config := project.NearestCompilerOptions(root, "vexascript.json")
		if config != "" {
			input, err = configuredEntrypoint(config)
		}
		if input == "" && err == nil {
			err = os.ErrNotExist
		}
		if err != nil {
			return fmt.Errorf("No bundle entrypoint provided. Pass --bundle <input> or add \"entrypoint\" to %s/vexascript.json", filepath.ToSlash(root))
		}
	} else {
		input, err = filepath.Abs(input)
		if err != nil {
			return err
		}
	}
	port, err := strconv.Atoi(options["--port"])
	if err != nil || port < 0 || port > 65535 {
		return fmt.Errorf("Invalid port %q", options["--port"])
	}
	mappings, err := serveMappings(filepath.Dir(input))
	if err != nil {
		return err
	}
	if err := ensureRuntimeDependencies(input, out, errOut); err != nil {
		return err
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	fmt.Fprintf(out, "Bundling %s...\n", filepath.ToSlash(input))
	var message string
	return compilationFailure(input, devserver.Listen(ctx, devserver.Options{
		Root: root, Entry: input, Port: port, Mappings: mappings,
		Bundle: func() (devserver.Bundle, error) {
			started := time.Now()
			var timings graphTimings
			graph, warnings, err := compileGraphWithOptions(input, options["--no-type-check"] != "true", modulegraph.Options{}, errOut, &timings)
			if err != nil {
				return devserver.Bundle{}, err
			}
			printWarnings(errOut, warnings)
			emitStart := time.Now()
			code, err := jsemit.Bundle(graph, false, compilerOptions(input, options))
			if err != nil {
				return devserver.Bundle{}, err
			}
			emit := time.Since(emitStart)
			message = fmt.Sprintf("Bundled in %gms (parse %gms, analysis %gms, emit %gms)\n",
				roundedMilliseconds(time.Since(started)), roundedMilliseconds(timings.parse), roundedMilliseconds(timings.analysis), roundedMilliseconds(emit))
			return devserver.Bundle{Code: code, Files: graph.Files()}, nil
		},
		OnBundle: func() { fmt.Fprint(out, message) },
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
	}))
}

func serveMappings(directory string) ([]devserver.Mapping, error) {
	_, root := project.NearestCompilerOptions(directory, "vexascript.json")
	if root == "" {
		return nil, nil
	}
	config, err := readProject(root)
	if err != nil {
		return nil, err
	}
	return parseServeMappings(root, config)
}

func parseServeMappings(root string, config projectConfig) ([]devserver.Mapping, error) {
	var entries []devserver.Mapping
	add := func(from, to string) {
		destination := strings.TrimPrefix(path.Join("/", to), "/")
		if destination == "" {
			return
		}
		if !filepath.IsAbs(from) {
			from = filepath.Join(root, from)
		}
		entries = append(entries, devserver.Mapping{From: from, To: destination})
	}
	data := strings.TrimSpace(string(config.ServeMappings))
	if strings.HasPrefix(data, "[") {
		var values []json.RawMessage
		if err := json.Unmarshal(config.ServeMappings, &values); err != nil {
			return nil, err
		}
		for _, raw := range values {
			var entry struct {
				From *string
				To   *string
			}
			if json.Unmarshal(raw, &entry) == nil && entry.From != nil && entry.To != nil {
				add(*entry.From, *entry.To)
			}
		}
	} else if strings.HasPrefix(data, "{") {
		reader := json.NewDecoder(strings.NewReader(data))
		if _, err := reader.Token(); err != nil {
			return nil, err
		}
		for reader.More() {
			key, err := reader.Token()
			if err != nil {
				return nil, err
			}
			var raw json.RawMessage
			if err := reader.Decode(&raw); err != nil {
				return nil, err
			}
			var destination *string
			if json.Unmarshal(raw, &destination) == nil && destination != nil {
				add(key.(string), *destination)
			}
		}
	}
	return entries, nil
}

func openBrowser(url string) error {
	command := os.Getenv("BROWSER")
	args := []string{url}
	if command == "" {
		switch runtime.GOOS {
		case "darwin":
			command = "open"
		case "windows":
			command = "cmd"
			args = []string{"/c", "start", "", url}
		default:
			command = "xdg-open"
		}
	}
	browser := exec.Command(command, args...)
	if err := browser.Start(); err != nil {
		return err
	}
	go func() { _ = browser.Wait() }()
	return nil
}
