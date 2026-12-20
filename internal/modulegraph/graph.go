// Package modulegraph discovers local modules for the native compiler and editor.
package modulegraph

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf16"

	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/jsmodule"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/project"
	"github.com/soywiz/vexascript/internal/syntax"
)

type Module struct {
	Path               string
	ID                 string
	Static             bool
	JSXImportSource    string
	Program            *syntax.Program
	JavaScript         *jsmodule.Module
	Analysis           *analysis.Result
	Dependencies       []Dependency
	Assets             map[*syntax.Import]Asset
	ImportedExtensions map[string][]analysis.Extension
	GlobalSpecifier    string
}

type Asset struct {
	Path string
	JSON json.RawMessage
	Text *string
}

type Dependency struct {
	Specifier    string
	Module       *Module
	NodeExternal bool
}

// EmitsRawTypeScript reports whether the bundle emits this module from syntax.
func (m *Module) EmitsRawTypeScript() bool {
	extension := strings.ToLower(filepath.Ext(m.Path))
	return !m.Static && (extension == ".ts" || extension == ".tsx")
}

type Graph struct {
	Entry *Module
	// Dependencies precede their importers. IDs are assigned on discovery.
	Modules                []*Module
	GlobalModules          []*Module
	AssumeGlobals          bool
	experimentalDecorators bool
	analysisSources        <-chan *declarationSources
}

type ReadModule func(string) (*syntax.Program, error)

type Options struct {
	NodeExternals bool
	// Prefetch can prepare a source module before ReadModule consumes it.
	Prefetch func(string)
}

func Load(entry string, options Options, read ReadModule) (*Graph, error) {
	graph := &Graph{}
	root := filepath.Dir(entry)
	paths := project.ResolveImportPaths(root)
	settings := project.ResolveEmitOptions(root)
	graph.experimentalDecorators = settings.ExperimentalDecorators
	jsxRuntime := settings.ImportSource
	programs := make(map[string]*syntax.Program)
	readProgram := func(path string) (*syntax.Program, error) {
		if program := programs[path]; program != nil {
			return program, nil
		}
		program, err := read(path)
		if err == nil {
			programs[path] = program
		}
		return program, err
	}
	var prefetch func(string)
	if options.Prefetch != nil {
		prefetch = func(path string) {
			if programs[path] == nil {
				options.Prefetch(path)
			}
		}
	}
	globalOptions := project.ResolveGlobalSymbols(root)
	graph.AssumeGlobals = globalOptions.Assume
	globalPrograms := newDeclarationSources()
	globalByPath := make(map[string]*Module)
	for _, path := range globalOptions.SourceFiles() {
		if path == entry {
			continue
		}
		var program *syntax.Program
		if graph.AssumeGlobals {
			program = globalPrograms.program(path)
		} else {
			var err error
			program, err = readProgram(path)
			if err != nil {
				return nil, err
			}
		}
		if program != nil {
			module := &Module{Path: path, Program: program, Static: true}
			graph.GlobalModules = append(graph.GlobalModules, module)
			if !graph.AssumeGlobals && path != entry {
				globalByPath[globalPrograms.identity(path)] = module
			}
		}
	}
	staticModules, err := prepareStaticModules(entry, paths, globalPrograms.identity, readProgram, prefetch)
	if err != nil {
		return nil, err
	}
	if runtime.GOMAXPROCS(0) > 1 {
		// Ambient declarations and built-in scopes can load while the remaining
		// modules are discovered. An early graph error may leave the result unread.
		prepared := make(chan *declarationSources, 1)
		graph.analysisSources = prepared
		go func() {
			sources := newDeclarationSources()
			sources.projectAmbientTypes(entry)
			analysis.PrepareStandardRuntime()
			prepared <- sources
		}()
	}
	modules := make(map[string]*Module)
	moduleIndex := 0
	nextModuleID := func() string {
		id := fmt.Sprintf("__vexa_module_%d", moduleIndex)
		moduleIndex++
		return id
	}

	var visit func(path, id string) (*Module, error)
	visit = func(path, id string) (*Module, error) {
		key := globalPrograms.identity(path)
		if module := modules[key]; module != nil {
			return module, nil
		}
		if id == "" {
			id = nextModuleID()
		}
		module := globalByPath[key]
		if module != nil {
			module.ID = id
		} else {
			module = &Module{Path: path, ID: id, Static: staticModules[key]}
		}
		var err error
		switch strings.ToLower(filepath.Ext(path)) {
		case ".js", ".cjs", ".mjs":
			var source []byte
			source, err = os.ReadFile(path)
			if err == nil {
				javascript, rewriteError := jsmodule.Rewrite(string(source))
				if rewriteError != nil {
					err = fmt.Errorf("Unable to parse bundled module '%s': %w", filepath.ToSlash(path), rewriteError)
				} else {
					module.JavaScript = &javascript
				}
			}
		default:
			module.Program, err = readProgram(path)
		}
		if err != nil {
			return nil, err
		}
		modules[key] = module
		seenSpecifiers := make(map[string]bool)
		imports := module.imports(jsxRuntime)
		for index := range imports {
			reference := &imports[index]
			reference.path, reference.err = resolve(path, reference.specifier, paths, options.NodeExternals)
			if prefetch != nil && reference.err == nil && !isAsset(reference.specifier, reference.path) && parsesSourceModule(reference.path) {
				prefetch(reference.path)
			}
		}
		for _, reference := range imports {
			statement, specifier, dependencyPath := reference.statement, reference.specifier, reference.path
			if reference.err != nil {
				return nil, reference.err
			}
			var err error
			if dependencyPath != "" && isAsset(specifier, dependencyPath) && statement != nil && module.Static {
				asset, err := readAsset(dependencyPath, strings.HasSuffix(specifier, "?text"))
				if err != nil {
					return nil, err
				}
				if module.Assets == nil {
					module.Assets = make(map[*syntax.Import]Asset)
				}
				module.Assets[statement] = asset
				continue
			}
			if seenSpecifiers[specifier] {
				continue
			}
			seenSpecifiers[specifier] = true
			dependency := Dependency{
				Specifier:    specifier,
				NodeExternal: options.NodeExternals && dependencyPath == "" && !IsNodeBuiltin(specifier),
			}
			if dependencyPath != "" {
				if isAsset(specifier, dependencyPath) {
					dependency.Module, err = visitAssetGraphModule(graph, modules, dependencyPath, specifier, nextModuleID)
				} else {
					dependency.Module, err = visit(dependencyPath, "")
				}
				if err != nil {
					return nil, err
				}
			}
			module.Dependencies = append(module.Dependencies, dependency)
		}
		if id == "__vexa_entry__" && !graph.AssumeGlobals {
			for _, global := range graph.GlobalModules {
				if global.Path == path {
					continue
				}
				if global.ID == "" && len(global.imports(jsxRuntime)) > 0 {
					if _, err := visit(global.Path, ""); err != nil {
						return nil, err
					}
				}
				if global.ID == "" {
					continue
				}
				specifier, err := filepath.Rel(filepath.Dir(path), global.Path)
				if err != nil {
					return nil, err
				}
				specifier = filepath.ToSlash(specifier)
				if !strings.HasPrefix(specifier, ".") {
					specifier = "./" + specifier
				}
				global.GlobalSpecifier = specifier
				if !seenSpecifiers[specifier] {
					seenSpecifiers[specifier] = true
					module.Dependencies = append(module.Dependencies, Dependency{Specifier: specifier, Module: global})
				}
			}
		}
		graph.Modules = append(graph.Modules, module)
		return module, nil
	}

	graph.Entry, err = visit(entry, "__vexa_entry__")
	if err != nil {
		return nil, err
	}
	return graph, nil
}

// Only source files reachable along static imports inline assets before bundling.
// The module loader needs a separate factory for an asset reached through a lazy import.
func prepareStaticModules(entry string, paths project.ImportPaths, identity func(string) string, read ReadModule, prefetch func(string)) (map[string]bool, error) {
	prepared := make(map[string]bool)
	var prepare func(string) error
	prepare = func(path string) error {
		key := identity(path)
		if prepared[key] {
			return nil
		}
		program, err := read(path)
		if err != nil {
			return err
		}
		prepared[key] = true
		var dependencies []string
		for _, node := range program.Body {
			statement, ok := node.(*syntax.Import)
			if !ok || !statement.Runtime() || strings.HasSuffix(statement.Path(), "?text") {
				continue
			}
			dependency, err := resolve(path, statement.Path(), paths, true)
			if err == nil && parsesSourceModule(dependency) {
				dependencies = append(dependencies, dependency)
				if prefetch != nil {
					prefetch(dependency)
				}
			}
		}
		for _, dependency := range dependencies {
			if err := prepare(dependency); err != nil {
				return err
			}
		}
		return nil
	}
	if !parsesSourceModule(entry) {
		return prepared, nil
	}
	return prepared, prepare(entry)
}

func parsesSourceModule(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".vx", ".ts", ".tsx":
		return true
	default:
		return false
	}
}

func moduleIdentity(path string) string {
	if physical, err := filepath.EvalSymlinks(path); err == nil {
		return physical
	}
	return path
}

type moduleImport struct {
	statement *syntax.Import
	specifier string
	path      string
	err       error
}

func (m *Module) imports(jsxRuntime string) []moduleImport {
	var imports []moduleImport
	if m.JavaScript != nil {
		for _, specifier := range m.JavaScript.Dependencies {
			imports = append(imports, moduleImport{specifier: specifier})
		}
	} else {
		for _, node := range m.Program.Body {
			switch statement := node.(type) {
			case *syntax.Import:
				if statement.Runtime() {
					imports = append(imports, moduleImport{statement: statement, specifier: statement.Path()})
				}
			case *syntax.Export:
				if statement.From != nil && !statement.TypeOnly {
					imports = append(imports, moduleImport{specifier: statement.Path()})
				}
			}
		}
		if m.Program.MayContainDynamicImports() || (m.Static && jsxRuntime != "") {
			syntax.Walk(m.Program, func(node syntax.Node) {
				switch node := node.(type) {
				case *syntax.Call:
					if specifier, ok := node.StaticImportPath(); ok {
						imports = append(imports, moduleImport{specifier: specifier})
					}
				case *syntax.JSX, *syntax.Fragment:
					if m.Static {
						m.JSXImportSource = jsxRuntime
					}
				}
			})
		}
		if m.JSXImportSource != "" {
			imports = append([]moduleImport{{specifier: m.JSXImportSource}}, imports...)
		}
	}
	return imports
}

func visitAssetGraphModule(graph *Graph, modules map[string]*Module, path, specifier string, nextID func() string) (*Module, error) {
	text := strings.HasSuffix(specifier, "?text")
	key := moduleIdentity(path)
	if text {
		key += "?text"
	}
	if module := modules[key]; module != nil {
		return module, nil
	}
	content, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	code := bytes.TrimSpace(content)
	if text || isTextAsset(path) {
		code, _ = lexer.Text(utf16.Encode([]rune(string(content)))).MarshalJSON()
	} else if !json.Valid(code) {
		return nil, fmt.Errorf("Invalid JSON asset %s", path)
	}
	if text {
		path += "?text"
	}
	module := &Module{
		Path: path, ID: nextID(),
		JavaScript: &jsmodule.Module{Code: "module.exports = " + string(code) + ";"},
	}
	modules[key] = module
	graph.Modules = append(graph.Modules, module)
	return module, nil
}

// CompiledModules returns the source modules that can produce code for a bundle.
func (g *Graph) CompiledModules() []*Module {
	if g.AssumeGlobals || len(g.GlobalModules) == 0 {
		return g.Modules
	}
	var inlineGlobals []*Module
	for _, module := range g.GlobalModules {
		if module.ID == "" {
			inlineGlobals = append(inlineGlobals, module)
		}
	}
	return slices.Concat(inlineGlobals, g.Modules)
}

type AnalysisOptions struct {
	CheckTypes    bool
	TranspileOnly bool
}

const maxParallelDiagnosticWorkers = 4

// Analyze checks the graph and returns the modules in diagnostic order.
func (g *Graph) Analyze(options AnalysisOptions) []*Module {
	staged := false
	if options.CheckTypes && runtime.GOMAXPROCS(0) > 1 {
		rawModules := 0
		for _, module := range g.CompiledModules() {
			if module.EmitsRawTypeScript() {
				rawModules++
				if rawModules > 1 {
					staged = true
					break
				}
			}
		}
	}
	sources := g.analyze(options, staged)
	modules := g.CompiledModules()
	if options.CheckTypes && slices.ContainsFunc(modules, func(m *Module) bool {
		return m.Analysis != nil && len(m.Analysis.Issues) > 0
	}) {
		return sources.diagnosticOrder(g.Entry, modules)
	}
	return modules
}

// Match the checker's import order, including type-only edges between bundled
// modules. These edges must not change JavaScript module IDs or execution order.
func (sources *declarationSources) diagnosticOrder(entry *Module, modules []*Module) []*Module {
	byPath := make(map[string]*Module)
	for _, module := range modules {
		if module.Program != nil {
			byPath[sources.identity(module.Path)] = module
		}
	}
	ordered := make([]*Module, 0, len(modules))
	seen := make(map[*Module]bool)
	var visit func(*Module)
	visit = func(module *Module) {
		if module == nil || seen[module] {
			return
		}
		seen[module] = true
		if module.Program != nil {
			for _, node := range module.Program.Body {
				if decl, ok := node.(*syntax.Import); ok {
					target, pkg := sources.declarationImportEntry(module.Path, decl.Path(), sources.importPaths(module.Path))
					if !pkg && target != "" {
						visit(byPath[sources.identity(target)])
					}
				}
			}
		}
		for _, dependency := range module.Dependencies {
			visit(dependency.Module)
		}
		ordered = append(ordered, module)
	}
	visit(entry)
	for _, module := range modules {
		visit(module)
	}
	return ordered
}

func (g *Graph) analyze(options AnalysisOptions, staged bool) *declarationSources {
	for _, module := range g.CompiledModules() {
		module.Analysis = nil
		module.ImportedExtensions = nil
	}
	var sources *declarationSources
	if g.analysisSources == nil {
		sources = newDeclarationSources()
	} else {
		sources = <-g.analysisSources
		g.analysisSources = nil
	}
	globals := ambientDeclarations{origins: make(map[syntax.Node]string)}
	globalModules := make(map[string]bool, len(g.GlobalModules))
	for _, module := range g.GlobalModules {
		sources.programs[sources.identity(module.Path)] = module.Program
		globals.addGlobals(module.Path, module.Program.Body)
		globalModules[sources.identity(module.Path)] = true
	}
	for _, module := range g.Modules {
		if module.Program != nil {
			sources.programs[sources.identity(module.Path)] = module.Program
		}
	}
	type diagnosticJob struct {
		module     *Module
		options    analysis.Options
		prepared   map[string]analysis.ImportedType
		extensions map[string][]analysis.Extension
	}
	var jobs []diagnosticJob
	domLibraries := make(map[string]bool)
	modules := g.CompiledModules()
	if staged {
		sources.graphRanks = make(map[*syntax.Program]int, len(modules))
		for index, module := range modules {
			if module.Program != nil {
				sources.graphRanks[module.Program] = index + 1
			}
		}
	}
	for _, module := range modules {
		if module.Program == nil {
			continue
		}
		sources.requestRank = sources.graphRanks[module.Program]
		visibleGlobals := globals
		moduleIdentity := sources.identity(module.Path)
		if globalModules[moduleIdentity] {
			visibleGlobals = ambientDeclarations{origins: make(map[syntax.Node]string)}
			for _, other := range g.GlobalModules {
				if sources.identity(other.Path) != moduleIdentity {
					visibleGlobals.addGlobals(other.Path, other.Program.Body)
				}
			}
		}
		ambient := sources.projectAmbientTypes(module.Path).withGlobals(visibleGlobals)
		sources.values[module.Program] = declarationValues{}
		fromPath := make(map[string]*Module, len(module.Dependencies))
		for _, dependency := range module.Dependencies {
			fromPath[dependency.Specifier] = dependency.Module
		}
		imports := make(map[string]analysis.ImportedType)
		types := make(map[string]analysis.TypeImport)
		paths := sources.importPaths(module.Path)
		extensions := make(map[string][]analysis.Extension)
		var allExtensions []analysis.Extension
		for _, statement := range module.Program.Body {
			decl, ok := statement.(*syntax.Import)
			if !ok {
				continue
			}
			target := fromPath[decl.Path()]
			var available map[string]analysis.ImportedType
			if target == nil {
				available = nodeFunctionTypes(module.Path, decl.Path())
			} else {
				available = sources.values[target.Program].local
			}
			sources.addImports(module.Path, paths, decl, imports, types)
			for _, specifier := range decl.Specifiers {
				if imported, found := available[specifier.Imported.Name]; found {
					imports[specifier.BoundName().Name] = imported
				}
				if target != nil && target.Analysis != nil {
					for _, info := range target.Analysis.ExportedExtensions[specifier.Imported.Name] {
						info.Name = specifier.BoundName().Name
						extensions[info.Name] = append(extensions[info.Name], info)
						allExtensions = append(allExtensions, info)
					}
				}
			}
		}
		module.ImportedExtensions = extensions
		domLibrary := false
		// VexaScript lowering needs DOM constructors and promise signatures even without diagnostics.
		if options.CheckTypes || !module.EmitsRawTypeScript() {
			directory := filepath.Dir(module.Path)
			var known bool
			domLibrary, known = domLibraries[directory]
			if !known {
				domLibrary = project.HasDOMLibrary(directory)
				domLibraries[directory] = domLibrary
			}
		}
		analysisOptions := analysis.Options{
			Imports: imports, Extensions: allExtensions, Types: types, TypeModules: sources.typeModules(module.Path),
			AmbientDeclarations: ambient.globals, AmbientOrigins: ambient.origins, AmbientTypeImports: sources.ambientTypeImports(ambient),
			ExperimentalDecorators: g.experimentalDecorators,
			SkipTypeChecks:         !options.CheckTypes, DOMLibrary: domLibrary,
			ExportTypesOnly: options.TranspileOnly && module.EmitsRawTypeScript(),
		}
		signatureOptions := analysisOptions
		if staged && module.EmitsRawTypeScript() {
			// Make exported types available to importers in dependency order.
			// The diagnostic workers check the same modules after this pass.
			signatureOptions.ExportTypesOnly = true
			signatureOptions.SkipTypeChecks = true
		}
		result := analysis.Analyze(module.Program, signatureOptions)
		exports := result.ExportTypes(module.Program)
		if staged && module.EmitsRawTypeScript() {
			jobs = append(jobs, diagnosticJob{module, analysisOptions, exports, result.ExportedExtensions})
		}
		sources.values[module.Program] = declarationValues{local: exports, imported: imports}
		if module.EmitsRawTypeScript() {
			result = result.BundleDiagnostics()
		}
		module.Analysis = result
	}
	if len(jobs) == 0 {
		return sources
	}
	sources.diagnosticsMu = new(sync.Mutex)
	sources.unsafeValueLookup = new(atomic.Bool)
	// Start larger modules first so they can overlap with the smaller checks.
	// Each job still uses the dependency order established by the export pass.
	slices.SortStableFunc(jobs, func(left, right diagnosticJob) int {
		return cmp.Compare(right.module.Program.Location().End.Offset, left.module.Program.Location().End.Offset)
	})
	work := make(chan diagnosticJob, len(jobs))
	for _, job := range jobs {
		work <- job
	}
	close(work)
	var workers sync.WaitGroup
	var needsSerial atomic.Bool
	for worker := 0; worker < min(runtime.GOMAXPROCS(0), len(jobs), maxParallelDiagnosticWorkers); worker++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for job := range work {
				result := analysis.Analyze(job.module.Program, job.options)
				if !analysis.EquivalentBundleExports(job.prepared, result.ExportTypes(job.module.Program), job.extensions, result.ExportedExtensions) {
					needsSerial.Store(true)
				}
				for _, issue := range result.Issues {
					if !issue.Warning {
						needsSerial.Store(true)
						break
					}
				}
				job.module.Analysis = result.BundleDiagnostics()
			}
		}()
	}
	workers.Wait()
	if needsSerial.Load() || sources.unsafeValueLookup.Load() {
		// Recheck with the original dependency order for precise diagnostics
		// and value lookups that require an unfinished module's scope.
		return g.analyze(options, false)
	}
	return sources
}

func Resolve(importer, specifier string) (string, error) {
	return resolve(importer, specifier, project.ResolveImportPaths(filepath.Dir(importer)), false)
}

func resolve(importer, specifier string, paths project.ImportPaths, nodeExternals bool) (string, error) {
	if target := mappedModulePath(specifier, paths); target != "" {
		return target, nil
	}
	if IsNodeBuiltin(specifier) {
		return "", nil
	}
	asset := strings.HasSuffix(specifier, "?text")
	relative := filepath.FromSlash(strings.TrimSuffix(specifier, "?text"))
	if !filepath.IsAbs(relative) && !strings.HasPrefix(specifier, "./") && !strings.HasPrefix(specifier, "../") {
		if paths.BaseURL != "" && paths.Mappings[filepath.ToSlash(relative)] == "" {
			if path := asModulePath(filepath.Join(paths.BaseURL, relative)); path != "" {
				return path, nil
			}
		}
		if nodeExternals && !asset {
			return "", nil
		}
		if path := resolvePackage(importer, strings.TrimSuffix(specifier, "?text")); path != "" {
			return path, nil
		}
		return "", fmt.Errorf("Unable to resolve %q imported by %q", specifier, filepath.ToSlash(importer))
	}
	path := relative
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(importer), relative)
	}
	if target := asModulePath(path); target != "" {
		if asset {
			return target, nil
		}
		switch strings.ToLower(filepath.Ext(target)) {
		case ".vx", ".ts", ".tsx", ".json", ".txt", ".css":
			return target, nil
		case ".js", ".cjs", ".mjs":
			if nodeExternals {
				return "", nil
			}
			return target, nil
		}
		return "", fmt.Errorf("Unsupported bundled source %q", specifier)
	}
	return "", fmt.Errorf("Unable to resolve %q imported by %q", specifier, filepath.ToSlash(importer))
}

func mappedModulePath(specifier string, paths project.ImportPaths) string {
	name, text := strings.CutSuffix(specifier, "?text")
	mapped := paths.Mappings[name]
	if mapped == "" {
		return ""
	}
	if text {
		if regularFile(mapped) {
			return mapped
		}
		return ""
	}
	target := moduleFile(mapped)
	switch strings.ToLower(filepath.Ext(target)) {
	case ".vx", ".ts", ".tsx":
		return target
	case ".txt", ".json", ".css":
		if strings.HasPrefix(specifier, ".") {
			return target
		}
	}
	return ""
}

func isTextAsset(path string) bool {
	extension := filepath.Ext(path)
	return strings.EqualFold(extension, ".txt") || strings.EqualFold(extension, ".css")
}

func isAsset(specifier, path string) bool {
	return strings.HasSuffix(specifier, "?text") || isTextAsset(path) || strings.EqualFold(filepath.Ext(path), ".json")
}

func readAsset(path string, text bool) (Asset, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return Asset{}, err
	}
	if text || isTextAsset(path) {
		value := string(content)
		return Asset{Path: path, Text: &value}, nil
	}
	var encoded bytes.Buffer
	if err := json.Compact(&encoded, content); err != nil {
		return Asset{}, fmt.Errorf("Invalid JSON asset %s: %w", path, err)
	}
	return Asset{Path: path, JSON: encoded.Bytes()}, nil
}

func (g *Graph) Files() []string {
	files := make([]string, 0, len(g.Modules)+len(g.GlobalModules))
	for _, module := range g.GlobalModules {
		files = append(files, module.Path)
	}
	for _, module := range g.Modules {
		files = append(files, strings.TrimSuffix(module.Path, "?text"))
		for _, asset := range module.Assets {
			files = append(files, asset.Path)
		}
	}
	return files
}

// Root finds the common directory used by bundle-relative filenames.
func (g *Graph) Root() string {
	if len(g.Modules) == 1 {
		return g.Modules[0].Path
	}
	root := filepath.Dir(g.Entry.Path)
	for _, module := range g.Modules {
		for {
			relative, err := filepath.Rel(root, module.Path)
			if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				break
			}
			parent := filepath.Dir(root)
			if root == parent {
				if runtime.GOOS == "windows" {
					return filepath.Dir(g.Entry.Path)
				}
				break
			}
			root = parent
		}
	}
	return root
}
