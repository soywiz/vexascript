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
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/lsp"
	"github.com/soywiz/vexascript/internal/mcp"
	"github.com/soywiz/vexascript/internal/syntax"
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

func commandHelpRequest(command string, args []string) ([]byte, bool) {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		return vexascript.CommandHelp(command)
	}
	return nil, false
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

type option struct {
	flag       string
	alias      string
	takesValue bool
	initial    string
}

func parseOptions(args []string, options []option) ([]string, map[string]string, error) {
	var inputs []string
	values := make(map[string]string, len(options))
	flags := make(map[string]option, len(options))
	for _, option := range options {
		if option.initial != "" {
			values[option.flag] = option.initial
		}
		flags[option.flag] = option
		if option.alias != "" {
			flags[option.alias] = option
		}
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			inputs = append(inputs, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") {
			inputs = append(inputs, arg)
			continue
		}
		flag, value, hasValue := strings.Cut(arg, "=")
		option, ok := flags[flag]
		if !ok {
			return nil, nil, fmt.Errorf("Unknown option '%s'", arg)
		}
		if option.takesValue && !hasValue {
			i++
			if i == len(args) {
				return nil, nil, fmt.Errorf("Option '%s' expects a value", option.flag)
			}
			value = args[i]
		} else if !option.takesValue {
			value = "true"
		}
		values[option.flag] = value
	}
	return inputs, values, nil
}
