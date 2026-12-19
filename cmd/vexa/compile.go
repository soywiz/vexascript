package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/jsemit"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
)

type compiled struct {
	path     string
	source   string
	lines    []string
	program  *syntax.Program
	analysis *analysis.Result
	phases   []phase
	warnings []analysis.Issue
}

type phase struct {
	name     string
	duration time.Duration
}

type emittedDiagnostics struct{}

func (emittedDiagnostics) Error() string { return "Compilation failed" }

func parseFile(path string, stderr io.Writer, sourcePrefix string, deferTokens bool) (*compiled, error) {
	file := &compiled{path: path}
	start := time.Now()
	source, err := readSource(path)
	if err != nil {
		return nil, err
	}
	file.source = sourcePrefix + string(source)
	file.phases = append(file.phases, phase{"source-load", time.Since(start)})
	start = time.Now()
	extension := strings.ToLower(filepath.Ext(path))
	options := lexer.Options{JSX: extension != ".ts", TypeScript: extension == ".ts" || extension == ".tsx"}
	parse := syntax.Parse
	if deferTokens {
		parse = syntax.ParseForCompilation
	}
	file.program, err = parse(file.source, options)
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
	return file, nil
}

func compileFile(path string, check bool, stderr io.Writer, sourcePrefix string) (*compiled, error) {
	externalCheck := startTypeScriptCheck(path, check)
	var parseDiagnostics bytes.Buffer
	diagnostics := stderr
	if externalCheck != nil {
		diagnostics = &parseDiagnostics
	}
	file, err := parseFile(path, diagnostics, sourcePrefix, !check)
	if err == nil {
		start := time.Now()
		options := modulegraph.DeclarationOptions(path, file.program, nil)
		options.SkipTypeChecks = !check || externalCheck != nil
		file.analysis = analysis.Analyze(file.program, options)
		file.phases = append(file.phases, phase{"analysis", time.Since(start)})
	}
	if externalCheck != nil {
		result := <-externalCheck
		if result.err != nil {
			return nil, result.err
		}
		check = false
		if file != nil {
			file.phases = append(file.phases, phase{"type-check", result.elapsed})
		}
		if _, writeError := parseDiagnostics.WriteTo(stderr); writeError != nil {
			return nil, writeError
		}
	}
	if err != nil {
		return nil, err
	}
	if check {
		if file.printErrors(stderr) {
			return nil, emittedDiagnostics{}
		}
		file.warnings = appendWarnings(file.warnings, file.analysis.Issues)
	}
	file.warnings = append(file.warnings, file.analysis.LoweringWarnings()...)
	return file, nil
}

func (f *compiled) printErrors(stderr io.Writer) bool {
	hasErrors := false
	for _, issue := range f.analysis.Issues {
		if !issue.Warning {
			f.printIssue(stderr, issue)
			hasErrors = true
		}
	}
	return hasErrors
}

func appendWarnings(warnings, issues []analysis.Issue) []analysis.Issue {
	for _, issue := range issues {
		if issue.Warning {
			warnings = append(warnings, issue)
		}
	}
	return warnings
}

func printWarnings(stderr io.Writer, warnings []analysis.Issue) {
	for _, issue := range warnings {
		fmt.Fprintf(stderr, "warning: %s at %d:%d\n", issue.Message, issue.Range.Start.Line+1, issue.Range.Start.Column+1)
	}
}

func (f *compiled) printIssue(stderr io.Writer, issue analysis.Issue) {
	if f.program != nil && strings.HasPrefix(issue.Code, "MYL2") && issue.Code != "MYL2019" && !issue.FullRange {
		if first, _, found := f.program.BoundaryTokens(issue.Range); found {
			issue.Range = first.Range
		}
	}
	line := issue.Range.Start.Line
	column := issue.Range.Start.Column
	fmt.Fprintf(stderr, "%s:%d:%d - error %s: %s\n", filepath.ToSlash(f.path), line+1, column+1, issue.Code, issue.Message)
	if f.lines == nil {
		f.lines = strings.Split(f.source, "\n")
	}
	if line < len(f.lines) && f.lines[line] != "" {
		width := max(1, issue.Range.End.Column-column)
		fmt.Fprintf(stderr, "%d %s\n%s%s\n", line+1, strings.TrimSuffix(f.lines[line], "\r"),
			strings.Repeat(" ", len(fmt.Sprint(line+1))+1+column), strings.Repeat("~", width))
	}
}

func configuredEntrypoint(directory string) (string, error) {
	project, err := readProject(directory)
	if err != nil {
		return "", err
	}
	return projectEntrypoint(directory, project)
}

func projectEntrypoint(directory string, project projectConfig) (string, error) {
	if project.Entrypoint == "" {
		return "", fmt.Errorf("No input provided and no \"entrypoint\" is configured in %s", filepath.ToSlash(filepath.Join(directory, "vexascript.json")))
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
		return buildDirectory(input, options["--out"], options, stdout, stderr)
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
	file, err := compileFile(input, check, stderr, "")
	if err != nil {
		return compilationFailure(input, err)
	}
	if err := writeCompiledFile(file, output, compilerOptions(input, options), start, stdout); err != nil {
		return err
	}
	printWarnings(stderr, file.warnings)
	return nil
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
	if err := ensureRuntimeDependencies(input, stdout, stderr); err != nil {
		return err
	}
	graph, warnings, err := compileGraph(input, check, stderr)
	if err != nil {
		return compilationFailure(input, err)
	}
	emit := compilerOptions(input, options)
	code, err := jsemit.Bundle(graph, platform == "node", emit)
	if err != nil {
		return err
	}
	if err := os.WriteFile(output, []byte(code), 0o666); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "Bundled: %s -> %s\n", filepath.ToSlash(input), filepath.ToSlash(output))
	printWarnings(stderr, warnings)
	return err
}

type graphTimings struct {
	parse, analysis time.Duration
}

type moduleParseResult struct {
	file        *compiled
	diagnostics string
	err         error
}

// The graph consumes modules in dependency order. Only lexing and parsing are
// speculative, and diagnostics are published when the graph reads the result.
type moduleParser struct {
	pending     map[string]<-chan moduleParseResult
	slots       chan struct{}
	workers     sync.WaitGroup
	deferTokens bool
}

func newModuleParser(deferTokens bool) *moduleParser {
	return &moduleParser{
		pending:     make(map[string]<-chan moduleParseResult),
		slots:       make(chan struct{}, runtime.GOMAXPROCS(0)-1),
		deferTokens: deferTokens,
	}
}

func (p *moduleParser) prefetch(filename string) {
	if p.pending[filename] != nil {
		return
	}
	select {
	case p.slots <- struct{}{}:
	default:
		return
	}
	result := make(chan moduleParseResult, 1)
	p.pending[filename] = result
	p.workers.Add(1)
	go func() {
		defer p.workers.Done()
		defer func() { <-p.slots }()
		var diagnostics bytes.Buffer
		file, err := parseFile(filename, &diagnostics, "", p.deferTokens)
		result <- moduleParseResult{file, diagnostics.String(), err}
	}()
}

func (p *moduleParser) read(filename string, stderr io.Writer) (*compiled, error) {
	if pending := p.pending[filename]; pending != nil {
		parsed := <-pending
		delete(p.pending, filename)
		if parsed.diagnostics != "" {
			_, _ = io.WriteString(stderr, parsed.diagnostics)
		}
		return parsed.file, parsed.err
	}
	return parseFile(filename, stderr, "", p.deferTokens)
}

func compileGraph(input string, check bool, stderr io.Writer) (*modulegraph.Graph, []analysis.Issue, error) {
	return compileGraphWithOptions(input, check, modulegraph.Options{}, stderr, nil)
}

func compileGraphWithOptions(input string, check bool, options modulegraph.Options, stderr io.Writer, timings *graphTimings) (*modulegraph.Graph, []analysis.Issue, error) {
	externalCheck := startTypeScriptCheck(input, check)
	var parseDiagnostics bytes.Buffer
	diagnostics := stderr
	if externalCheck != nil {
		diagnostics = &parseDiagnostics
	}
	sources := make(map[string]*compiled)
	parser := newModuleParser(!check)
	options.Prefetch = parser.prefetch
	graph, err := modulegraph.Load(input, options, func(filename string) (*syntax.Program, error) {
		file, err := parser.read(filename, diagnostics)
		if err != nil {
			return nil, err
		}
		if timings != nil {
			for _, phase := range file.phases {
				if phase.name == "parse" {
					timings.parse += phase.duration
				}
			}
		}
		sources[filename] = file
		return file.program, nil
	})
	parser.workers.Wait()
	var diagnosticOrder []*modulegraph.Module
	if err == nil {
		start := time.Now()
		diagnosticOrder = graph.Analyze(modulegraph.AnalysisOptions{
			CheckTypes:    check && externalCheck == nil,
			TranspileOnly: !check,
		})
		if timings != nil {
			timings.analysis = time.Since(start)
		}
	}
	if externalCheck != nil {
		if result := <-externalCheck; result.err != nil {
			return nil, nil, result.err
		}
		check = false
		if _, writeError := parseDiagnostics.WriteTo(stderr); writeError != nil {
			return nil, nil, writeError
		}
	}
	if err != nil {
		return nil, nil, err
	}
	var warnings []analysis.Issue
	hasErrors := false
	for _, module := range diagnosticOrder {
		if file := sources[module.Path]; check && file != nil {
			file.analysis = module.Analysis
			hasErrors = file.printErrors(stderr) || hasErrors
			warnings = appendWarnings(warnings, file.analysis.Issues)
		}
		if module.Analysis != nil {
			warnings = append(warnings, module.Analysis.LoweringWarnings()...)
		}
	}
	if hasErrors {
		return nil, nil, emittedDiagnostics{}
	}
	return graph, warnings, nil
}

func writeCompiledFile(file *compiled, output string, options jsemit.Options, started time.Time, stdout io.Writer) error {
	start := time.Now()
	options.RewriteImports = true
	emitted, err := jsemit.Emit(file.program, file.analysis, options)
	if err != nil {
		return err
	}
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
		value := roundedMilliseconds(times[name])
		parts = append(parts, fmt.Sprintf("%s %gms", name, value))
	}
	_, err = fmt.Fprintf(stdout, "Compiled: %s -> %s (%s)\n", filepath.ToSlash(file.path), filepath.ToSlash(output), strings.Join(parts, ", "))
	return err
}

func roundedMilliseconds(duration time.Duration) float64 {
	return math.Round(float64(duration)/float64(10*time.Microsecond)) / 100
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
	deno := options["--deno"] == "true"
	if err := ensureRuntimeDependencies(path, stdout, stderr); err != nil {
		return err
	}
	graph, warnings, err := compileGraphWithOptions(path, true, modulegraph.Options{NodeExternals: !deno}, stderr, nil)
	if err != nil {
		return err
	}
	code, err := jsemit.Bundle(graph, !deno, compilerOptions(path, options))
	if err != nil {
		return err
	}
	js, err := os.CreateTemp(filepath.Dir(path), ".vexa-run-*.mjs")
	if err != nil {
		return err
	}
	defer os.Remove(js.Name())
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
	if err := command.Run(); err != nil {
		return err
	}
	printWarnings(stderr, warnings)
	return nil
}
