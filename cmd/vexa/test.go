package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/jsemit"
	"github.com/soywiz/vexascript/internal/syntax"
)

var testFlagsWithValues = []string{
	"--test-concurrency", "--test-name-pattern", "--test-reporter", "--test-reporter-destination",
	"--test-shard", "--test-skip-pattern", "--test-timeout",
}

func splitTestArguments(args []string) (roots, flags []string) {
	for index := 0; index < len(args); index++ {
		arg := args[index]
		if arg == "--" {
			continue
		}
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
		dir, err := filepath.Abs(root)
		if err != nil {
			return nil, err
		}
		err = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				if path != dir && slices.Contains([]string{".git", "dist", "node_modules"}, entry.Name()) {
					return filepath.SkipDir
				}
			} else if entry.Type().IsRegular() && strings.HasSuffix(path, ".test.vx") {
				files = append(files, path)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	slices.Sort(files)
	return slices.Compact(files), nil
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
	for _, path := range files {
		file, err := compileFile(path, true, errOut, "test", "assert")
		if err != nil {
			return err
		}
		options := compilerOptions(path, nil)
		options.Conservative = true
		code := jsemit.Emit(file.program, file.analysis, options).Code
		tmp, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".vexa-test-*.mjs")
		if err != nil {
			return err
		}
		compiledFiles = append(compiledFiles, tmp.Name())
		_, writeErr := io.WriteString(tmp, testRuntimeImports(file.program)+code+"\n//# sourceURL="+filepath.ToSlash(path))
		if err := errors.Join(writeErr, tmp.Close()); err != nil {
			return err
		}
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
	output := strings.TrimSpace(stdout.String())
	diagnostics := strings.TrimSpace(stderr.String())
	if output != "" {
		fmt.Fprintln(out, output)
	}
	if diagnostics != "" {
		fmt.Fprintln(errOut, diagnostics)
	}
	if err != nil {
		switch {
		case diagnostics != "":
			return errors.New(diagnostics)
		case output != "":
			return errors.New(output)
		default:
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
