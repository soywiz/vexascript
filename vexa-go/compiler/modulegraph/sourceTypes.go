package modulegraph

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/project"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type declarationSources struct {
	editorRoot        string
	readsEditorRoot   bool
	editorExports     map[declarationKey]exportedDeclaration
	diagnosticsMu     *sync.Mutex
	unsafeValueLookup *atomic.Bool
	graphRanks        map[*syntax.Program]int
	requestRank       int
	programs          map[string]*syntax.Program
	values            map[*syntax.Program]declarationValues
	openProgram       func(string) (*syntax.Program, bool)
	navigation        bool
	preserveAliases   bool
	identities        map[string]string
	entries           map[declarationKey]string
	importEntries     map[declarationKey]declarationImport
	lookupTypes       map[lookupTypeCacheKey]map[string]analysis.TypeImport
	siblings          map[*syntax.Program][]syntax.Node
	paths             map[string]project.ImportPaths
	projectFiles      project.ProjectFiles
	ambient           map[string]ambientDeclarations
	references        map[*syntax.Program][]string
	projectTypes      map[string]ambientDeclarations
}

func (sources *declarationSources) lockDuringParallelChecking() func() {
	if sources.diagnosticsMu == nil {
		return func() {}
	}
	sources.diagnosticsMu.Lock()
	return sources.diagnosticsMu.Unlock
}

type lookupTypeCacheKey struct {
	// A namespace exposes only exports. The declaration's own annotations
	// can also see file-local names in the same program.
	namespace   string
	program     *syntax.Program
	requestRank int
}

type declarationImport struct {
	path          string
	packageImport bool
}

type declarationValues struct {
	local      map[string]analysis.ImportedType
	imported   map[string]analysis.ImportedType
	extensions map[string][]*analysis.Extension
}

func (values declarationValues) lookup(name string) analysis.ImportedType {
	if value, found := values.local[name]; found {
		return value
	}
	return values.imported[name]
}

func newDeclarationSources() *declarationSources {
	return &declarationSources{
		programs:      make(map[string]*syntax.Program),
		values:        make(map[*syntax.Program]declarationValues),
		identities:    make(map[string]string),
		entries:       make(map[declarationKey]string),
		importEntries: make(map[declarationKey]declarationImport),
		lookupTypes:   make(map[lookupTypeCacheKey]map[string]analysis.TypeImport),
		siblings:      make(map[*syntax.Program][]syntax.Node),
		paths:         make(map[string]project.ImportPaths),
		ambient:       make(map[string]ambientDeclarations),
		references:    make(map[*syntax.Program][]string),
		projectTypes:  make(map[string]ambientDeclarations),
	}
}

// EditorDeclarations belongs to one open document in a watched workspace.
// The server drops it when dependencies change. It never stores the analysis
// of the edited document, whose bindings and source ranges change on each edit.
type EditorDeclarations struct {
	sources *declarationSources
}

// CachedDeclaration borrows immutable syntax from a watched document.
// Files with triple-slash references need the resolver's additional edges.
func (d *EditorDeclarations) CachedDeclaration(path string) *syntax.Program {
	if d == nil || d.sources == nil {
		return nil
	}
	key, ok := d.sources.identities[path]
	if !ok {
		return nil
	}
	lower := strings.ToLower(path)
	if !strings.HasSuffix(lower, ".d.ts") && !strings.HasSuffix(lower, ".d.mts") && !strings.HasSuffix(lower, ".d.cts") {
		return nil
	}
	program := d.sources.programs[key]
	if len(d.sources.references[program]) != 0 {
		return nil
	}
	return program
}

// Unresolved names come from arbitrary edits. Keep caching declared names
// after the initial lookup budget, but stop growing the table with typos.
func (sources *declarationSources) cacheLookup(found exportedDeclaration, size int) bool {
	return sources.editorRoot == "" || size < 256 || found.exists()
}

func (d *EditorDeclarations) resolver(path string, program *syntax.Program, openProgram func(string) (*syntax.Program, bool)) *declarationSources {
	var sources *declarationSources
	if d != nil {
		sources = d.sources
	}
	// A dependency that imported the root may contain values inferred from
	// the previous edit. Rebuild that graph instead of reusing stale types.
	if sources == nil || sources.editorRoot != path || sources.readsEditorRoot && sources.programs[sources.identity(path)] != program {
		sources = newDeclarationSources()
		if d != nil {
			sources.editorRoot = path
			sources.editorExports = make(map[declarationKey]exportedDeclaration)
			d.sources = sources
		}
	}
	if sources.programs[sources.identity(path)] != program || sources.openProgram == nil {
		sources.openProgram = openProgram
	}
	sources.programs[sources.identity(path)] = program
	return sources
}

// Options resolves imported declarations. A nil receiver performs a one-shot lookup.
func (d *EditorDeclarations) Options(path string, program *syntax.Program, openProgram func(string) (*syntax.Program, bool)) analysis.Options {
	sources := d.resolver(path, program, openProgram)
	imports, types := sources.imports(path, program)
	ambient := sources.moduleAmbientTypes(path, program).withGlobals(sources.projectGlobals(path))
	return analysis.Options{
		SourcePath: path, Imports: imports, Types: types, TypeModules: sources.typeModules(path), Extensions: sources.editorExtensionImports(path, program),
		ReexportedExtensions: sources.namedExtensionReexports(path, program),
		AmbientDeclarations:  ambient.globals, AmbientOrigins: ambient.origins, AmbientTypeImports: sources.ambientTypeImports(ambient), DOMLibrary: project.HasDOMLibrary(filepath.Dir(path)),
		ExperimentalDecorators: project.ResolveEmitOptions(filepath.Dir(path)).ExperimentalDecorators,
		JSXIntrinsicTypes:      sources.importedJSXIntrinsicTypes(path, program),
	}
}

func (sources *declarationSources) importedJSXIntrinsicTypes(path string, program *syntax.Program) []analysis.TypeImport {
	var intrinsicTypes []analysis.TypeImport
	seen := make(map[string]bool)
	paths := sources.importPaths(path)
	for _, statement := range program.Body {
		imported, ok := statement.(*syntax.Import)
		if !ok {
			continue
		}
		entry, packageImport := sources.declarationImportEntry(path, imported.Path(), paths)
		if !packageImport || entry == "" || seen[entry] {
			continue
		}
		seen[entry] = true
		pkg := sources.program(entry)
		if pkg == nil {
			continue
		}
		for _, statement := range pkg.Body {
			exported, ok := statement.(*syntax.Export)
			if !ok {
				continue
			}
			namespace, ok := exported.Declaration.(*syntax.Namespace)
			if !ok {
				continue
			}
			module := exportedDeclaration{path: entry, program: &syntax.Program{Body: namespace.Body.Body}}
			if intrinsic := nestedDeclaration(module, "IntrinsicElements"); intrinsic.exists() {
				intrinsicTypes = append(intrinsicTypes, sources.typeImport(intrinsic))
			}
		}
	}
	return intrinsicTypes
}

func (sources *declarationSources) editorExtensionImports(path string, program *syntax.Program) []analysis.Extension {
	var extensions []analysis.Extension
	paths := sources.importPaths(path)
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Import)
		if !ok || decl.TypeOnly || len(decl.Specifiers) == 0 {
			continue
		}
		target, packageImport := sources.declarationImportEntry(path, decl.Path(), paths)
		if target == "" || packageImport {
			continue
		}
		module := sources.program(target)
		if module == nil && strings.EqualFold(filepath.Ext(target), ".ts") {
			if content, err := os.ReadFile(target); err == nil {
				module, _ = syntax.Parse(string(content), lexer.Options{JSX: true})
			}
		}
		if module == nil {
			continue
		}
		extensions = sources.appendExtensionImports(extensions, decl, target, module)
	}
	return extensions
}

func (sources *declarationSources) namedExtensionReexports(path string, program *syntax.Program) map[*syntax.ExportBinding][]*analysis.Extension {
	var bindings map[*syntax.ExportBinding][]*analysis.Extension
	if filepath.Ext(path) != ".vx" {
		return nil
	}
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Export)
		if !ok || decl.TypeOnly || decl.Specifiers == nil || decl.From == nil {
			continue
		}
		entry := sources.resolveModuleSource(path, decl.Path(), false)
		if filepath.Ext(entry) != ".vx" {
			continue
		}
		module := sources.program(entry)
		if module == nil {
			continue
		}
		for _, spec := range *decl.Specifiers {
			if spec.TypeOnly || spec.LocalName() != spec.Exported.Name {
				continue
			}
			if extensions := sources.extensionExports(entry, module, spec.LocalName()); len(extensions) > 0 {
				if bindings == nil {
					bindings = make(map[*syntax.ExportBinding][]*analysis.Extension)
				}
				bindings[spec] = extensions
			}
		}
	}
	return bindings
}

// A barrel can expose several overloads under one source name. Resolve
// the defining module first, then take that module's whole overload set.
func (sources *declarationSources) extensionExports(path string, program *syntax.Program, name string) []*analysis.Extension {
	direct := sources.valueTypes(path, program).extensions[name]
	if len(direct) > 0 || filepath.Ext(path) != ".vx" {
		return direct
	}
	found := sources.exportedDeclaration(path, name, make(map[declarationKey]bool))
	if found.program == nil || found.program == program || found.typeOnly || declaredIdentifier(found.node, name) == nil {
		return nil
	}
	return sources.valueTypes(found.path, found.program).extensions[name]
}

func (sources *declarationSources) appendExtensionImports(extensions []analysis.Extension, decl *syntax.Import, path string, program *syntax.Program) []analysis.Extension {
	if decl.TypeOnly {
		return extensions
	}
	for _, specifier := range decl.Specifiers {
		if specifier.TypeOnly {
			continue
		}
		for _, declaration := range sources.extensionExports(path, program, specifier.Imported.Name) {
			extension := *declaration
			extension.Name = specifier.BoundName().Name
			extensions = append(extensions, extension)
		}
	}
	return extensions
}

func (sources *declarationSources) imports(path string, program *syntax.Program) (map[string]analysis.ImportedType, map[string]analysis.TypeImport) {
	values := make(map[string]analysis.ImportedType)
	types := make(map[string]analysis.TypeImport)
	paths := sources.importPaths(path)
	for _, statement := range program.Body {
		if decl, ok := statement.(*syntax.Import); ok {
			sources.addImports(path, paths, decl, values, types)
		}
	}
	return values, types
}

func (sources *declarationSources) identity(path string) string {
	if identity, found := sources.identities[path]; found {
		return identity
	}
	identity := moduleIdentity(path)
	sources.identities[path] = identity
	return identity
}

func (sources *declarationSources) importPaths(path string) project.ImportPaths {
	directory := filepath.Dir(path)
	if paths, found := sources.paths[directory]; found {
		return paths
	}
	paths := sources.projectFiles.ResolveImportPaths(directory)
	sources.paths[directory] = paths
	return paths
}

func (sources *declarationSources) addImports(path string, paths project.ImportPaths, decl *syntax.Import, values map[string]analysis.ImportedType, types map[string]analysis.TypeImport) {
	if decl.SideEffectOnly {
		return
	}
	vexa := strings.EqualFold(filepath.Ext(path), ".vx")
	specifier := decl.Path()
	ambient := sources.projectAmbientTypes(path)
	if paths.Mappings[specifier] == "" && sources.addAmbientImports(path, ambient, decl, values, types, vexa) {
		return
	}
	if IsNodeBuiltin(specifier) && paths.Mappings[specifier] == "" {
		return
	}
	entry, packageImport := sources.declarationImportEntry(path, specifier, paths)
	if entry == "" {
		return
	}
	if !packageImport && (decl.DefaultImport != nil || decl.NamespaceImport != nil) {
		if asset := assetImportType(entry, strings.HasSuffix(specifier, "?text")); asset.Type != "" {
			for _, name := range []*syntax.Identifier{decl.DefaultImport, decl.NamespaceImport} {
				if name != nil && !decl.TypeOnly {
					values[name.Name] = asset
				}
			}
			return
		}
	}
	if decl.NamespaceImport != nil {
		types[decl.NamespaceImport.Name] = sources.typeImport(exportedDeclaration{namespace: entry})
	}
	if decl.DefaultImport != nil {
		found := sources.exportedDeclaration(entry, "default", make(map[declarationKey]bool))
		sources.installTypeImport(types, decl.DefaultImport.Name, found)
	}
	for _, name := range decl.Specifiers {
		found := sources.exportedDeclaration(entry, name.Imported.Name, make(map[declarationKey]bool))
		sources.installTypeImport(types, name.BoundName().Name, found)
		if decl.TypeOnly || name.TypeOnly || found.typeOnly {
			continue
		}
		if !packageImport {
			// A barrel can forward a value under another name. Use the same
			// provider that supplied the type, including through export *.
			path, sourceName := entry, name.Imported.Name
			if id := declarationIdentifier(found.node); id != nil && found.path != "" {
				path, sourceName = found.path, id.Name
			}
			// Reuse the provider's prepared exports even when the immediate
			// dependency is a TypeScript barrel with no local value binding.
			provider := sources.values[found.program]
			if vexa && strings.EqualFold(filepath.Ext(path), ".vx") {
				if program := sources.program(path); program != nil {
					provider = sources.valueTypes(path, program)
				}
			}
			if imported, known := provider.local[sourceName]; known {
				values[name.BoundName().Name] = imported
			}
		}
		if node, ok := found.node.(*syntax.Class); ok && vexa && packageImport {
			if isPublicClass(node) &&
				node.Name.Name == name.Imported.Name && node.Name.Name == name.BoundName().Name {
				values[node.Name.Name] = analysis.ImportedType{Class: true, Type: node.Name.Name}
			}
		}
	}
}

func (sources *declarationSources) addAmbientImports(path string, ambient ambientDeclarations, decl *syntax.Import, values map[string]analysis.ImportedType, types map[string]analysis.TypeImport, vexa bool) bool {
	return sources.addAmbientImportsAt(path, ambient, decl, values, types, vexa, sources.requestRank)
}

func (sources *declarationSources) addAmbientImportsAt(path string, ambient ambientDeclarations, decl *syntax.Import, values map[string]analysis.ImportedType, types map[string]analysis.TypeImport, vexa bool, requestRank int) bool {
	specifier := decl.Path()
	program := ambient.module(specifier)
	if program == nil {
		return false
	}
	for _, id := range []*syntax.Identifier{decl.NamespaceImport, decl.DefaultImport} {
		if id != nil {
			types[id.Name] = sources.ambientNamespaceTypeImport(path, specifier, ambient, requestRank)
		}
	}
	for _, item := range decl.Specifiers {
		name := item.BoundName().Name
		found := ambient.namedExport(path, specifier, item.Imported.Name, make(map[declarationKey]bool))
		if found.exists() {
			sources.installTypeImportAt(types, name, found, requestRank)
		} else if vexa && !decl.TypeOnly && !item.TypeOnly {
			values[name] = analysis.ImportedType{Type: "unknown"}
		}
	}
	return true
}

func (sources *declarationSources) ambientNamespaceTypeImport(path, specifier string, ambient ambientDeclarations, requestRank int) analysis.TypeImport {
	return analysis.TypeImport{NamespaceProgram: ambient.module(specifier), Namespace: func(name string) analysis.TypeImport {
		defer sources.lockDuringParallelChecking()()
		return sources.typeImportAt(ambient.namedExport(path, specifier, name, make(map[declarationKey]bool)), requestRank)
	}}
}

func (sources *declarationSources) typeModules(path string) func(string) analysis.TypeImport {
	return sources.typeModulesAt(path, sources.requestRank)
}

func (sources *declarationSources) typeModulesAt(path string, requestRank int) func(string) analysis.TypeImport {
	return func(specifier string) analysis.TypeImport {
		defer sources.lockDuringParallelChecking()()
		if module := sources.projectAmbientTypes(path).module(specifier); module != nil && sources.importPaths(path).Mappings[specifier] == "" {
			return sources.namespaceTypeImport(exportedDeclaration{path: path, program: module}, requestRank)
		}
		return sources.typeImportAt(exportedDeclaration{namespace: sources.declarationEntry(path, specifier)}, requestRank)
	}
}

func (sources *declarationSources) installTypeImport(types map[string]analysis.TypeImport, name string, found exportedDeclaration) {
	sources.installTypeImportAt(types, name, found, sources.requestRank)
}

func (sources *declarationSources) installTypeImportAt(types map[string]analysis.TypeImport, name string, found exportedDeclaration, requestRank int) {
	if declared := sources.typeImportAt(found, requestRank); declared.Declaration != nil || declared.ValueDeclaration != nil || declared.Namespace != nil {
		types[name] = declared
	}
}

func (sources *declarationSources) resolveDeclarationImport(path, specifier string, paths project.ImportPaths) (string, bool) {
	target, err := sources.moduleLookup().resolve(path, specifier, paths, true)
	if err != nil {
		return "", false
	}
	packageImport := target == "" && !strings.HasPrefix(specifier, ".") && !filepath.IsAbs(specifier)
	if packageImport {
		return packageDeclarationEntry(path, specifier), true
	}
	return target, false
}

func (sources *declarationSources) declarationImportEntry(path, specifier string, paths project.ImportPaths) (string, bool) {
	key := declarationKey{filepath.Dir(path), specifier}
	if cached, ok := sources.importEntries[key]; ok {
		return cached.path, cached.packageImport
	}
	entry, packageImport := sources.resolveDeclarationImport(path, specifier, paths)
	sources.importEntries[key] = declarationImport{path: entry, packageImport: packageImport}
	return entry, packageImport
}

func (sources *declarationSources) typeImport(found exportedDeclaration) analysis.TypeImport {
	return sources.typeImportAt(found, sources.requestRank)
}

func (sources *declarationSources) typeLookup(source exportedDeclaration, requestRank int) func(string) analysis.TypeImport {
	key := lookupTypeCacheKey{namespace: source.namespace, program: source.program, requestRank: requestRank}
	return func(name string) analysis.TypeImport {
		defer sources.lockDuringParallelChecking()()
		cache := sources.lookupTypes[key]
		if cache == nil {
			cache = make(map[string]analysis.TypeImport)
			sources.lookupTypes[key] = cache
		}
		if imported, known := cache[name]; known {
			return imported
		}
		var found exportedDeclaration
		if source.namespace != "" {
			found = sources.exportedDeclaration(source.namespace, name, make(map[declarationKey]bool))
		} else {
			found = sources.localDeclaration(source.path, source.program, name, make(map[declarationKey]bool))
		}
		imported := sources.typeImportAt(found, requestRank)
		if sources.cacheLookup(found, len(cache)) {
			cache[name] = imported
		}
		return imported
	}
}

func (sources *declarationSources) typeImportAt(found exportedDeclaration, requestRank int) analysis.TypeImport {
	if found.namespace != "" {
		return analysis.TypeImport{
			SourcePath: found.namespace, NamespaceProgram: sources.program(found.namespace),
			PackageDependency: strings.Contains(filepath.ToSlash(found.namespace), "/node_modules/"),
			Namespace:         sources.typeLookup(found, requestRank),
		}
	}
	if found.node == nil && found.namespaceBody != nil {
		if found.ambientModule != "" {
			return sources.ambientNamespaceTypeImport(found.path, found.ambientModule, sources.projectAmbientTypes(found.path), requestRank)
		}
		return sources.namespaceTypeImport(exportedDeclaration{path: found.path, program: found.namespaceBody}, requestRank)
	}
	if namespace, ok := found.node.(*syntax.Namespace); ok {
		return sources.namespaceTypeImport(exportedDeclaration{path: found.path, program: &syntax.Program{Body: namespace.Body.Body}}, requestRank)
	}
	switch found.node.(type) {
	case *syntax.TypeAlias, *syntax.Interface, *syntax.InterfaceMethod, *syntax.InterfaceProperty, *syntax.Function, *syntax.Enum, *syntax.Class, *syntax.Variable:
		siblings, cached := sources.siblings[found.program]
		if !cached {
			siblings = sourceTypeDeclarations(found.program)
			sources.siblings[found.program] = siblings
		}
		result := analysis.TypeImport{
			Declaration:       found.node,
			SourcePath:        found.path,
			SourceProgram:     sources.program(found.path),
			LexicalProgram:    found.program,
			LookupTypeModule:  sources.typeModulesAt(found.path, requestRank),
			AmbientSignatures: ambientFunctionSignatures(found),
			Siblings:          siblings,
			PackageDependency: strings.Contains(filepath.ToSlash(found.path), "/node_modules/"),
			Lookup:            sources.typeLookup(found, requestRank),
			LookupValueType: func(name string) analysis.ImportedType {
				return sources.valueTypesAt(found.path, found.program, requestRank).lookup(name)
			},
		}
		if value, ok := found.node.(*syntax.Variable); ok {
			result.Declaration, result.ValueDeclaration = nil, value
			name, named := found.location.(*syntax.Identifier)
			if !named {
				name, named = value.Name.(*syntax.Identifier)
			}
			if named {
				for _, statement := range found.program.Body {
					if exported, ok := statement.(*syntax.Export); ok && !exported.Default {
						statement = exported.Declaration
					} else if !found.localName && !strings.EqualFold(filepath.Ext(found.path), ".vx") {
						continue
					}
					if alias, ok := statement.(*syntax.TypeAlias); ok && alias.Name.Name == name.Name {
						result.Declaration = alias
						break
					}
				}
			}
		}
		if found.namespaceBody != nil {
			namespace := sources.namespaceTypeImport(exportedDeclaration{path: found.path, program: found.namespaceBody}, requestRank)
			result.Namespace, result.NamespaceProgram = namespace.Namespace, namespace.NamespaceProgram
		}
		return result
	}
	return analysis.TypeImport{}
}

func (sources *declarationSources) namespaceTypeImport(namespace exportedDeclaration, requestRank int) analysis.TypeImport {
	return analysis.TypeImport{NamespaceProgram: namespace.program, Namespace: func(name string) analysis.TypeImport {
		defer sources.lockDuringParallelChecking()()
		return sources.typeImportAt(nestedDeclaration(namespace, name), requestRank)
	}}
}

func nestedDeclaration(namespace exportedDeclaration, name string) exportedDeclaration {
	for _, statement := range namespace.program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if id := declaredIdentifier(statement, name); id != nil {
			return exportedDeclaration{node: statement, program: namespace.program, path: namespace.path, location: id}
		}
	}
	return exportedDeclaration{}
}

func ambientFunctionSignatures(found exportedDeclaration) []*syntax.Function {
	function, ok := found.node.(*syntax.Function)
	if !ok || !function.Declared && !function.MissingBody {
		return nil
	}
	var overloads []*syntax.Function
	for _, statement := range found.program.Body {
		if exported, ok := statement.(*syntax.Export); ok {
			statement = exported.Declaration
		}
		if candidate, ok := statement.(*syntax.Function); ok && candidate.Name.Name == function.Name.Name &&
			(candidate.Declared || candidate.MissingBody) {
			overloads = append(overloads, candidate)
		}
	}
	return overloads
}

func (sources *declarationSources) program(path string) *syntax.Program {
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".vx" && ext != ".ts" && ext != ".tsx" && ext != ".mts" && ext != ".cts" {
		return nil
	}
	key := sources.identity(path)
	if program, cached := sources.programs[key]; cached {
		if sources.editorRoot != "" && key == sources.identity(sources.editorRoot) {
			sources.readsEditorRoot = true
		}
		return program
	}
	if sources.openProgram != nil {
		if program, open := sources.openProgram(path); open {
			sources.programs[key] = program
			return program
		}
	}
	var program *syntax.Program
	if source, err := os.ReadFile(path); err == nil {
		suffix := ".d" + ext
		if strings.HasSuffix(strings.ToLower(path), suffix) && ext != ".vx" {
			program = syntax.ParseDeclarations(string(source))
			if program != nil {
				if references := referencedPaths(path, source); len(references) != 0 {
					sources.references[program] = references
				}
			}
		} else {
			program, _ = syntax.Parse(string(source), lexer.Options{TypeScript: ext != ".vx", JSX: ext == ".vx" || ext == ".tsx"})
		}
	}
	sources.programs[key] = program
	return program
}

func (sources *declarationSources) valueTypes(path string, program *syntax.Program) declarationValues {
	return sources.valueTypesAt(path, program, sources.requestRank)
}

func (sources *declarationSources) valueTypesAt(path string, program *syntax.Program, requestRank int) declarationValues {
	if rank := sources.graphRanks[program]; sources.unsafeValueLookup != nil && rank != 0 && rank >= requestRank {
		sources.unsafeValueLookup.Store(true)
	}
	if sources.diagnosticsMu != nil {
		// Workers can read the planned exports. Any on-demand analysis writes
		// into its own resolver caches.
		if values, known := sources.values[program]; known {
			return values
		}
		sources.diagnosticsMu.Lock()
		temporary := *sources
		temporary.requestRank = requestRank
		temporary.diagnosticsMu = nil
		temporary.values = maps.Clone(sources.values)
		temporary.programs = maps.Clone(sources.programs)
		temporary.identities = maps.Clone(sources.identities)
		temporary.entries = maps.Clone(sources.entries)
		temporary.importEntries = maps.Clone(sources.importEntries)
		temporary.paths = maps.Clone(sources.paths)
		temporary.siblings = maps.Clone(sources.siblings)
		temporary.ambient = maps.Clone(sources.ambient)
		temporary.references = maps.Clone(sources.references)
		temporary.projectTypes = maps.Clone(sources.projectTypes)
		temporary.lookupTypes = make(map[lookupTypeCacheKey]map[string]analysis.TypeImport)
		sources.diagnosticsMu.Unlock()
		return temporary.valueTypesAt(path, program, requestRank)
	}
	if values, known := sources.values[program]; known {
		return values
	}
	// Type-only modules are absent from the runtime graph. Analyze them on demand
	// and mark the in-progress entry before following any type queries they make.
	sources.values[program] = declarationValues{}
	values, types := sources.imports(path, program)
	ambient := sources.moduleAmbientTypes(path, program)
	result := analysis.Analyze(program, analysis.Options{
		SourcePath: path, Imports: values, Types: types, TypeModules: sources.typeModules(path), SkipTypeChecks: true,
		AmbientDeclarations: ambient.globals, AmbientOrigins: ambient.origins, AmbientTypeImports: sources.ambientTypeImports(ambient),
	})
	sources.values[program] = declarationValues{local: result.ExportTypes(program), imported: values, extensions: result.ExportedExtensions}
	return sources.values[program]
}

func sourceTypeDeclarations(program *syntax.Program) []syntax.Node {
	return appendSourceTypeDeclarations(nil, program.Body)
}

func appendSourceTypeDeclarations(locals []syntax.Node, body []syntax.Node) []syntax.Node {
	for _, statement := range body {
		if decl, explicit := statement.(*syntax.Export); explicit {
			statement = decl.Declaration
		}
		switch node := statement.(type) {
		case *syntax.Namespace:
			if node.Global {
				locals = appendSourceTypeDeclarations(locals, node.Body.Body)
			} else if node.ExternalModule == nil {
				locals = append(locals, node)
			}
		case *syntax.TypeAlias, *syntax.Interface, *syntax.Class:
			locals = append(locals, statement)
		}
	}
	return locals
}
