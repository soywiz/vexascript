package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/jsbundle"
	"github.com/soywiz/vexascript/internal/jsemit"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type compiled struct {
	path     string
	source   string
	program  *syntax.Program
	analysis *analysis.Result
	phases   []phase
}

type phase struct {
	name     string
	duration time.Duration
}

type emittedDiagnostics struct{}

func (emittedDiagnostics) Error() string { return "Compilation failed" }

func compileFile(path string, check bool, stderr io.Writer, extraGlobals ...string) (*compiled, error) {
	file := &compiled{path: path}
	start := time.Now()
	source, err := readSource(path)
	if err != nil {
		return nil, err
	}
	file.source = string(source)
	file.phases = append(file.phases, phase{"source-load", time.Since(start)})
	start = time.Now()
	extension := strings.ToLower(filepath.Ext(path))
	options := lexer.Options{JSX: extension != ".ts", TypeScript: extension == ".ts" || extension == ".tsx"}
	file.program, err = syntax.Parse(file.source, options)
	if err != nil {
		var tokenizeError *lexer.Error
		var parseError *syntax.Error
		switch {
		case errors.As(err, &tokenizeError):
			file.printIssue(stderr, analysis.Issue{Code: "MYL1001", Message: err.Error(), Range: tokenizeError.Range})
		case errors.As(err, &parseError):
			file.printIssue(stderr, analysis.Issue{Code: "MYL1000", Message: err.Error(), Range: parseError.Token.Range})
		default:
			return nil, err
		}
		return nil, emittedDiagnostics{}
	}
	file.phases = append(file.phases, phase{"parse", time.Since(start)})
	start = time.Now()
	file.analysis = analysis.Analyze(file.program, extraGlobals...)
	file.phases = append(file.phases, phase{"analysis", time.Since(start)})
	if check && len(file.analysis.Issues) > 0 {
		for _, issue := range file.analysis.Issues {
			file.printIssue(stderr, issue)
		}
		return nil, emittedDiagnostics{}
	}
	return file, nil
}

func (f *compiled) printIssue(stderr io.Writer, issue analysis.Issue) {
	line := issue.Range.Start.Line
	column := issue.Range.Start.Column
	fmt.Fprintf(stderr, "%s:%d:%d - error %s: %s\n", filepath.ToSlash(f.path), line+1, column+1, issue.Code, issue.Message)
	sourceLines := strings.Split(f.source, "\n")
	if line < len(sourceLines) && sourceLines[line] != "" {
		width := max(1, issue.Range.End.Column-column)
		fmt.Fprintf(stderr, "%d %s\n%s%s\n", line+1, strings.TrimSuffix(sourceLines[line], "\r"),
			strings.Repeat(" ", len(fmt.Sprint(line+1))+1+column), strings.Repeat("~", width))
	}
}

func configuredEntrypoint(directory string) (string, error) {
	path := filepath.Join(directory, "vexascript.json")
	config, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	var project struct {
		Entrypoint string
	}
	if err == nil {
		if err := json.Unmarshal(config, &project); err != nil {
			return "", fmt.Errorf("read %s: %w", path, err)
		}
	}
	if project.Entrypoint == "" {
		return "", fmt.Errorf("No bundle entrypoint provided. Add \"entrypoint\" to %s", path)
	}
	if filepath.IsAbs(project.Entrypoint) {
		return project.Entrypoint, nil
	}
	return filepath.Join(directory, project.Entrypoint), nil
}

func build(command string, args []string, stdout, stderr io.Writer) error {
	start := time.Now()
	flags := []option{
		{flag: "--out", alias: "-o", takesValue: true},
		{flag: "--platform", takesValue: true, initial: "browser"},
		{flag: "--target", takesValue: true, initial: "optimized"},
		{flag: "--jsx-factory", takesValue: true},
		{flag: "--jsx-fragment-factory", takesValue: true},
		{flag: "--transpile-only"},
	}
	if command == "build" {
		flags = append(flags, option{flag: "--bundle"})
	}
	inputs, options, err := parseOptions(args, flags)
	if err != nil {
		return err
	}
	input := ""
	if len(inputs) > 0 {
		input, err = filepath.Abs(inputs[0])
	} else {
		var cwd string
		cwd, err = os.Getwd()
		if err == nil {
			input, err = configuredEntrypoint(cwd)
		}
	}
	if err != nil {
		return err
	}
	if info, err := os.Stat(input); err == nil && info.IsDir() {
		return errors.New("Directory builds are still being ported to Go")
	}
	output := options["--out"]
	if output == "" {
		output = strings.TrimSuffix(input, filepath.Ext(input)) + ".js"
	}
	output, err = filepath.Abs(output)
	if err != nil {
		return err
	}
	isBundle := command == "bundle" || options["--bundle"] == "true"
	check := options["--transpile-only"] != "true"
	if isBundle {
		return buildBundle(input, output, options, check, stdout, stderr)
	}
	file, err := compileFile(input, check, stderr)
	if err != nil {
		return compilationFailure(input, err)
	}
	return writeCompiledFile(file, output, start, stdout)
}

func compilationFailure(input string, err error) error {
	if errors.Is(err, emittedDiagnostics{}) {
		return fmt.Errorf("Compilation failed for %s", filepath.ToSlash(input))
	}
	return err
}

func buildBundle(input, output string, options map[string]string, check bool, stdout, stderr io.Writer) error {
	platform := options["--platform"]
	if platform != "browser" && platform != "node" {
		return fmt.Errorf("Unsupported bundle platform %q. Supported platforms: browser, node", platform)
	}
	switch strings.ToLower(filepath.Ext(input)) {
	case ".ts", ".tsx":
		if check {
			return errors.New("The Go TypeScript bundle backend currently requires --transpile-only")
		}
		if err := jsbundle.Build(jsbundle.Options{
			Input: input, Output: output, Platform: platform,
			JSXFactory: options["--jsx-factory"], JSXFragment: options["--jsx-fragment-factory"],
		}); err != nil {
			return err
		}
	default:
		file, err := compileFile(input, check, stderr)
		if err != nil {
			return compilationFailure(input, err)
		}
		code := jsemit.Bundle(file.program, file.analysis, input, platform == "node")
		if err := os.WriteFile(output, []byte(code), 0o666); err != nil {
			return err
		}
	}
	_, err := fmt.Fprintf(stdout, "Bundled: %s -> %s\n", filepath.ToSlash(input), filepath.ToSlash(output))
	return err
}

func writeCompiledFile(file *compiled, output string, started time.Time, stdout io.Writer) error {
	start := time.Now()
	emitted := jsemit.Emit(file.program, file.analysis)
	sourceMap, err := emitted.SourceMap(filepath.Base(file.path), filepath.Base(output), file.source)
	if err != nil {
		return err
	}
	file.phases = append(file.phases, phase{"emit", time.Since(start)})
	start = time.Now()
	if err := os.WriteFile(output+".map", sourceMap, 0o666); err != nil {
		return err
	}
	code := emitted.Code + "\n//# sourceMappingURL=" + filepath.Base(output) + ".map"
	if err := os.WriteFile(output, []byte(code), 0o666); err != nil {
		return err
	}
	file.phases = append(file.phases, phase{"write", time.Since(start)}, phase{"total", time.Since(started)})
	times := make(map[string]time.Duration, len(file.phases))
	for _, measurement := range file.phases {
		times[measurement.name] = measurement.duration
	}
	parts := make([]string, 0, 9)
	for _, name := range []string{"source-load", "project-load", "declarations", "type-check", "parse", "analysis", "emit", "write", "total"} {
		value := math.Round(float64(times[name])/float64(10*time.Microsecond)) / 100
		parts = append(parts, fmt.Sprintf("%s %gms", name, value))
	}
	_, err = fmt.Fprintf(stdout, "Compiled: %s -> %s (%s)\n", filepath.ToSlash(file.path), filepath.ToSlash(output), strings.Join(parts, ", "))
	return err
}

func runProgram(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	inputs, options, err := parseOptions(args, []option{
		{flag: "--target", takesValue: true, initial: "conservative"},
		{flag: "--deno", alias: "-deno"},
	})
	if err != nil {
		return err
	}
	if len(inputs) == 0 {
		return errors.New("Missing required argument 'input'")
	}
	path, err := filepath.Abs(inputs[0])
	if err != nil {
		return err
	}
	file, err := compileFile(path, true, stderr)
	if err != nil {
		return err
	}
	js, err := os.CreateTemp(filepath.Dir(path), ".vexa-run-*.mjs")
	if err != nil {
		return err
	}
	defer os.Remove(js.Name())
	deno := options["--deno"] == "true"
	code := jsemit.Bundle(file.program, file.analysis, path, !deno)
	_, writeErr := io.WriteString(js, code+"\n//# sourceURL="+filepath.ToSlash(path))
	closeErr := js.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	command := exec.Command("node", js.Name())
	if deno {
		command = exec.Command("deno", "run", "-A", js.Name())
	}
	command.Stdin, command.Stdout, command.Stderr = stdin, stdout, stderr
	return command.Run()
}
