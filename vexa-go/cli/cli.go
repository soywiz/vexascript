package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/cli/mcp"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/lsp"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr); err != nil {
		if !errors.Is(err, emittedDiagnostics{}) && !errors.Is(err, lsp.ErrUncleanShutdown) {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(1)
	}
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	if slices.Contains(args, "-V") || slices.Contains(args, "--version") {
		_, err := fmt.Fprintln(stdout, vexascript.Version)
		return err
	}
	for len(args) > 0 && args[0] == "vexa" {
		args = args[1:]
	}
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" || len(args) == 1 && args[0] == "help" {
		_, err := io.WriteString(stdout, vexascript.Help)
		return err
	}

	if slices.Contains(args, "--lsp") || slices.Contains(args, "--language-server") {
		return lsp.Serve(stdin, stdout)
	}
	if strings.Contains(args[0], " ") {
		parts := strings.Fields(args[0])
		if len(parts) != 0 && parts[0] == "run" {
			args = append(parts, args[1:]...)
		}
	}
	command, args := args[0], args[1:]
	if command == "help" {
		if len(args) > 0 {
			if content, ok := vexascript.CommandHelp(args[0]); ok {
				_, err := stdout.Write(content)
				return err
			}
		}
		_, err := io.WriteString(stdout, strings.ReplaceAll(vexascript.FullHelp, "@VERSION@", vexascript.Version))
		return err
	}
	if help, ok := commandHelpRequest(command, args); ok {
		_, err := stdout.Write(help)
		return err
	}
	switch command {
	case "init":
		return initializeProject(args, stdout)
	case "tokens", "ast":
		inputs, _, err := parseOptions(args, nil)
		if err != nil {
			return err
		}
		if len(inputs) == 0 {
			return errors.New("Missing required argument 'input'")
		}
		return inspect(command, inputs[0], stdout)
	case "build", "bundle":
		return build(command, args, stdout, stderr)
	case "run":
		return runProgram(args, stdin, stdout, stderr)
	case "syntax":
		return printSyntax(args, stdout)
	case "lsp":
		return lsp.Serve(stdin, stdout)
	case "mcp":
		_, options, err := parseOptions(args, []option{{flag: "--root", takesValue: true, initial: "."}})
		if err != nil {
			return err
		}
		root, err := filepath.Abs(options["--root"])
		if err != nil {
			return err
		}
		return mcp.Serve(stdin, stdout, root)
	case "format":
		return formatFile(args, stdout)
	case "test":
		return runTests(args, stdout, stderr)
	case "serve":
		return serve(args, stdout, stderr)
	default:
		_, pathError := os.Stat(command)
		if !strings.HasPrefix(command, "-") && (strings.ContainsAny(command, "/.") || pathError == nil) {
			return runProgram(append([]string{command}, args...), stdin, stdout, stderr)
		}
		return fmt.Errorf("Unknown command '%s'", command)
	}
}

func inspect(command, input string, stdout io.Writer) error {
	source, err := readSource(input)
	if err != nil {
		return err
	}
	var result any
	if command == "tokens" {
		result, err = lexer.Tokenize(string(source), lexer.Options{})
	} else {
		result, err = syntax.Parse(string(source), lexer.Options{})
	}
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(stdout)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	return encoder.Encode(result)
}

func readSource(input string) ([]byte, error) {
	source, err := os.ReadFile(input)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			path, absErr := filepath.Abs(input)
			if absErr != nil {
				return nil, absErr
			}
			return nil, fmt.Errorf("ENOENT: no such file or directory, open '%s'", filepath.ToSlash(path))
		}
		return nil, err
	}
	return source, nil
}
