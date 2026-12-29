package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/runtime/jsemit"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var testFlagsWithValues = []string{
	"--test-concurrency", "--test-name-pattern", "--test-reporter", "--test-reporter-destination",
	"--test-shard", "--test-skip-pattern", "--test-timeout",
}

func splitTestArguments(args []string) (roots, flags []string) {
	separator := slices.Index(args, "--")
	if separator >= 0 {
		args = slices.Delete(slices.Clone(args), separator, separator+1)
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		if !strings.HasPrefix(arg, "-") {
			roots = append(roots, arg)
			continue
		}
		flags = append(flags, arg)
		if slices.Contains(testFlagsWithValues, arg) && index+1 < len(args) {
			index++
			flags = append(flags, args[index])
		}
	}
	return
}

func discoverTests(roots []string) ([]string, error) {
	if len(roots) == 0 {
		roots = []string{"."}
	}
	var files []string
	for _, root := range roots {
		path, err := filepath.Abs(root)
		if err != nil {
			return nil, err
		}
		entry, err := os.Stat(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil, fmt.Errorf("ENOENT: no such file or directory, stat '%s'", filepath.ToSlash(path))
			}
			return nil, err
		}
		if entry.IsDir() {
			discovered, err := discoverDirectoryTests(path)
			if err != nil {
				return nil, err
			}
			files = append(files, discovered...)
		} else if entry.Mode().IsRegular() && strings.HasSuffix(path, ".test.vx") {
			files = append(files, path)
		}
	}
	slices.Sort(files)
	return slices.Compact(files), nil
}

func discoverDirectoryTests(directory string) ([]string, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, entry := range entries {
		name := entry.Name()
		path := filepath.Join(directory, name)
		if entry.IsDir() && !slices.Contains([]string{".git", "dist", "node_modules"}, name) {
			nested, err := discoverDirectoryTests(path)
			if err != nil {
				return nil, err
			}
			files = append(files, nested...)
		} else if entry.Type().IsRegular() && strings.HasSuffix(name, ".test.vx") {
			files = append(files, path)
		}
	}
	return files, nil
}

func runTests(args []string, out, errOut io.Writer) error {
	roots, flags := splitTestArguments(args)
	files, err := discoverTests(roots)
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return errors.New("No .test.vx files found")
	}
	var compiledFiles []string
	defer func() {
		for _, filename := range compiledFiles {
			_ = os.Remove(filename)
		}
	}()
	prefix := strings.TrimRight(vexascript.TestDeclarations, "\r\n") + "\n"
	for index, path := range files {
		file, err := compileFile(path, true, errOut, prefix)
		if err != nil {
			return err
		}
		options := compilerOptions(path, nil)
		options.Conservative = true
		options.PreserveSourceLineOffsets = true
		emitted, err := jsemit.Emit(file.program, file.analysis, options)
		if err != nil {
			return err
		}
		filename := fmt.Sprintf("%s.vexa-test-%d-%d.mjs", path, os.Getpid(), index)
		compiledFiles = append(compiledFiles, filename)
		code := testRuntimeImports(file.program) + emitted.Code + "\n//# sourceURL=" + filepath.ToSlash(path)
		if err := os.WriteFile(filename, []byte(code), 0o666); err != nil {
			return err
		}
		printWarnings(errOut, file.warnings)
	}
	nodeArgs := append([]string{"--test"}, flags...)
	command := exec.Command("node", append(nodeArgs, compiledFiles...)...)
	for _, variable := range os.Environ() {
		if !strings.HasPrefix(variable, "NODE_TEST_CONTEXT=") {
			command.Env = append(command.Env, variable)
		}
	}
	var stdout, stderr bytes.Buffer
	command.Stdout, command.Stderr = &stdout, &stderr
	err = command.Run()
	output := stdout.String()
	diagnostics := stderr.String()
	if strings.TrimSpace(output) != "" {
		fmt.Fprintln(out, strings.TrimRight(output, " \t\r\n"))
	}
	if strings.TrimSpace(diagnostics) != "" {
		fmt.Fprintln(errOut, strings.TrimRight(diagnostics, " \t\r\n"))
	}
	if err != nil {
		output, diagnostics := strings.TrimSpace(output), strings.TrimSpace(diagnostics)
		switch {
		case diagnostics != "":
			return errors.New(diagnostics)
		case output != "":
			return errors.New(output)
		default:
			var status *exec.ExitError
			if errors.As(err, &status) {
				return fmt.Errorf("Node test runner exited with code %d", status.ExitCode())
			}
			return err
		}
	}
	if len(files) == 1 {
		_, err = fmt.Fprintln(out, "1 test file passed")
	} else {
		_, err = fmt.Fprintf(out, "%d test files passed\n", len(files))
	}
	return err
}

func testRuntimeImports(program *syntax.Program) string {
	imported := make(map[string]bool)
	for _, statement := range program.Body {
		if declaration, ok := statement.(*syntax.Import); ok {
			for _, name := range []*syntax.Identifier{declaration.DefaultImport, declaration.NamespaceImport} {
				if name != nil {
					imported[name.Name] = true
				}
			}
			for _, binding := range declaration.Specifiers {
				imported[binding.BoundName().Name] = true
			}
		}
	}
	var text strings.Builder
	if !imported["test"] {
		text.WriteString("import test from \"node:test\";\n")
	}
	if !imported["assert"] {
		text.WriteString("import assert from \"node:assert/strict\";\n")
	}
	return text.String()
}
