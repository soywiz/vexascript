package jsemit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func Bundle(graph *modulegraph.Graph, nodePlatform bool, options Options) (string, error) {
	code, _, err := EmitBundle(graph, nodePlatform, options, "")
	return code, err
}

// EmitBundle collects VexaScript source locations only when a map is requested.
func EmitBundle(graph *modulegraph.Graph, nodePlatform bool, options Options, mapOutput string) (string, []byte, error) {
	options.EmitSourceMap = mapOutput != ""
	var sections, globalSections []sourceMapSection
	var out strings.Builder
	external := "__vexaMissingExternal"
	if nodePlatform {
		external = "__vexaExternalRequire"
		out.WriteString("import { createRequire as __vexaCreateRequire } from \"node:module\";\n")
		out.WriteString("const __vexaExternalRequire = __vexaCreateRequire(import.meta.url);\n")
	}

	var globalCode, globalExports []string
	if !graph.AssumeGlobals {
		for _, module := range graph.GlobalModules {
			if module.GlobalSpecifier != "" {
				globalCode = append(globalCode, "await __vexaImport("+quoted(module.GlobalSpecifier)+");")
				continue
			}
			var section sourceMapSection
			code, names, err := moduleCode(module, options, true, true, &section)
			if err != nil {
				return "", nil, err
			}
			globalExports = append(globalExports, names...)
			if len(section.lines) > 0 {
				section.offset += lineCount(globalCode)
				globalSections = append(globalSections, section)
			}
			if code != "" {
				globalCode = append(globalCode, code)
			}
		}
	}

	out.WriteString("const __vexaDependencyMaps = {\n")
	for index, module := range graph.Modules {
		if index > 0 {
			out.WriteString(",\n")
		}
		fmt.Fprintf(&out, "%q: {%s}", module.ID, dependencyMap(module.Dependencies))
	}
	out.WriteString("\n};\nconst __vexaModules = {\n")
	root := graph.Root()
	var exported []string
	lastOffset, line := 0, 0
	emissions := emitBundleModules(graph, options)
	for index, module := range graph.Modules {
		if index > 0 {
			out.WriteString(",\n")
		}
		entry := module == graph.Entry
		code, names, err := emissions[index].code, emissions[index].names, emissions[index].err
		if err != nil {
			return "", nil, err
		}
		section := emissions[index].section
		if entry {
			exported = append(globalExports, names...)
			if len(globalCode) > 0 {
				if options.EmitSourceMap {
					section.offset += lineCount(globalCode)
				}
				if code != "" {
					globalCode = append(globalCode, code)
				}
				code = strings.Join(globalCode, "\n")
			}
		}
		offset := writeModule(&out, module, displayFilename(root, module.Path), code)
		if options.EmitSourceMap {
			line += strings.Count(out.String()[lastOffset:offset], "\n")
			lastOffset = offset
			if entry {
				for _, global := range globalSections {
					global.offset += line
					sections = append(sections, global)
				}
			}
			if len(section.lines) > 0 {
				section.offset += line
				sections = append(sections, section)
			}
		}
	}

	out.WriteString("\n};\n")
	out.WriteString(strings.ReplaceAll(vexascript.BundleRuntime, "__VEXA_EXTERNAL__", external))
	fmt.Fprintf(&out, "const __vexaEntry = await __vexaAwaitModule(%q);\n", graph.Entry.ID)
	writeExports(&out, exported)
	if !options.EmitSourceMap {
		return out.String(), nil, nil
	}
	data, err := encodeSourceMap(mapOutput, sections, true)
	return out.String(), data, err
}

func lineCount(chunks []string) int {
	count := 0
	for _, chunk := range chunks {
		count += 1 + strings.Count(chunk, "\n")
	}
	return count
}

type bundledModuleEmission struct {
	section sourceMapSection
	code    string
	names   []string
	err     error
}

// Module emission uses private state. Bundle assembly reads the results in
// graph order so worker scheduling does not affect output or error order.
func emitBundleModules(graph *modulegraph.Graph, options Options) []bundledModuleEmission {
	emissions := make([]bundledModuleEmission, len(graph.Modules))
	workers := min(runtime.GOMAXPROCS(0), len(graph.Modules))
	var emitters sync.WaitGroup
	emit := func(worker int) {
		for index := worker; index < len(graph.Modules); index += workers {
			module := graph.Modules[index]
			emission := &emissions[index]
			emission.code, emission.names, emission.err = moduleCode(module, options, module == graph.Entry, false, &emission.section)
		}
	}
	for worker := 1; worker < workers; worker++ {
		emitters.Add(1)
		go func() {
			defer emitters.Done()
			emit(worker)
		}()
	}
	emit(0)
	emitters.Wait()
	return emissions
}

func dependencyMap(dependencies []modulegraph.Dependency) string {
	var parts []string
	for _, dependency := range dependencies {
		id := "null"
		if dependency.Module != nil {
			id = quoted(dependency.Module.ID)
		}
		parts = append(parts, quoted(dependency.Specifier)+":"+id)
	}
	return strings.Join(parts, ",")
}

func displayFilename(root, module string) string {
	relative, err := filepath.Rel(root, module)
	if err != nil || relative == "." {
		return filepath.Base(module)
	}
	relative = filepath.ToSlash(relative)
	if !strings.HasPrefix(relative, ".") {
		relative = "./" + relative
	}
	return relative
}

func writeModule(out *strings.Builder, module *modulegraph.Module, filename, code string) int {
	id := module.ID
	fmt.Fprintf(out, "%q: async function (module, exports, __requireFrom) {\n", id)
	var external []string
	for _, dependency := range module.Dependencies {
		if dependency.NodeExternal {
			external = append(external, quoted(dependency.Specifier))
		}
	}
	fallback := fmt.Sprintf("__requireFrom(%q, specifier)", id)
	resolve := "specifier"
	if len(external) > 0 {
		fmt.Fprintf(out, "  const __vexaRequireHere = __vexaCreateRequire(%s);\n", quoted(module.Path))
		fmt.Fprintf(out, "  const __vexaIsExternal = (specifier) => [%s].includes(specifier);\n", strings.Join(external, ", "))
		fallback = "__vexaIsExternal(specifier) ? __vexaRequireHere(specifier) : " + fallback
		resolve = "__vexaIsExternal(specifier) ? __vexaRequireHere.resolve(specifier) : " + resolve
	}
	fmt.Fprintf(out, `  const require = (specifier) => %s;
  const __vexaImport = (specifier) => __vexaImportFrom(%q, specifier);
  require.resolve = (specifier) => %s;
  const __filename = %s;
  const __dirname = %s;
`, fallback, id, resolve, quoted(filename), quoted(filepath.ToSlash(filepath.Dir(filename))))
	offset := out.Len()
	for line := range strings.SplitSeq(code, "\n") {
		if line != "" {
			out.WriteString("  " + line)
		}
		out.WriteByte('\n')
	}
	out.WriteByte('}')
	return offset
}

func writeExports(out *strings.Builder, names []string) {
	var clause []string
	seen := make(map[string]bool)
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		if name == "default" {
			continue
		}
		fmt.Fprintf(out, "const __vexa_export_%s = __vexaEntry[%q];\n", name, name)
		clause = append(clause, "__vexa_export_"+name+" as "+name)
	}
	if len(clause) == 0 {
		out.WriteString("export {};")
	} else {
		fmt.Fprintf(out, "export { %s };", strings.Join(clause, ", "))
	}
	if seen["default"] {
		out.WriteString("\nexport default __vexaEntry.default;")
	}
}

// Keep the entry's named exports in the order of the emitted assignments.
type moduleSection struct {
	lines, names []string
}

func moduleCode(module *modulegraph.Module, options Options, entry, global bool, section *sourceMapSection) (string, []string, error) {
	if module.JavaScript != nil {
		return module.JavaScript.Code, module.JavaScript.Exports, nil
	}
	result := module.Analysis
	extension := strings.ToLower(filepath.Ext(module.Path))
	typeScript := extension == ".ts" || extension == ".tsx"
	if module.EmitsRawTypeScript() && result == nil {
		result = &analysis.Result{}
	}
	e := newEmitter(result, options).withOptionalAssignmentScope()
	e.decorators.root = module.Program
	e.prepareForeignStructs(module.Program)
	e.bundled = true
	e.reemitStaticDependency = module.Static && !entry
	implicitExports := strings.EqualFold(filepath.Ext(module.Path), ".vx")
	e.compactEnumWrapper = !entry && (implicitExports || module.Static && typeScript)
	if implicitExports {
		e.lowerControlExpressions(module.Program)
	}
	var assets, body, exported []string
	var prelude, functions, implicit moduleSection
	var hoisted *moduleSection
	if !global && module.HasRuntimeImports() {
		hoisted = &functions
	}
	destination := "exports."
	if global {
		destination = "globalThis."
	}
	var children []emittedStatement
	if options.EmitSourceMap && implicitExports {
		e.blockStatements = &children
		section.path, section.source = module.Path, module.Source
	}
	add := func(statement syntax.Node, code string) {
		if code == "" {
			return
		}
		body = append(body, code)
		if e.blockStatements != nil {
			section.lines = appendSourceLines(section.lines, statement, code, children)
		}
	}
	for _, statement := range module.Program.Body {
		children = children[:0]
		if dependency, ok := statement.(*syntax.Import); ok {
			if asset, exists := module.Assets[dependency]; exists {
				assets = append(assets, e.assetBindings(dependency, asset)...)
				continue
			}
			add(statement, e.importCode(dependency, true, false))
			continue
		}
		if export, ok := statement.(*syntax.Export); ok {
			code, names := e.commonJSExport(export, hoisted)
			add(statement, e.withDecoratorRuntime(code))
			exported = append(exported, names...)
			continue
		}
		add(statement, e.withDecoratorRuntime(e.statement(statement)))
		if implicitExports {
			section := &implicit
			if _, ok := statement.(*syntax.Function); ok && hoisted != nil {
				section = &prelude
			}
			for _, name := range e.runtimeExportNames(statement, false) {
				if !global {
					section.names = append(section.names, name)
				}
				section.lines = append(section.lines, destination+name+" = "+annotatedName(statement, name)+";")
			}
		}
	}
	body = append(body, implicit.lines...)
	if module.GlobalSpecifier != "" {
		body = append(body, "Object.assign(globalThis, exports);")
	}
	if declaration := e.optionalAssignmentDeclaration(); declaration != "" {
		prelude.lines = append(prelude.lines, declaration)
	}
	if err := *e.emissionError; err != nil {
		return "", nil, err
	}
	if module.JSXImportSource != "" {
		binding := fmt.Sprintf("const { h: %s, Fragment: %s } = require(%s);",
			e.options.JSXFactory, e.options.JSXFragmentFactory, quoted(module.JSXImportSource))
		assets = append(assets, binding)
	}
	if e.blockStatements != nil {
		section.offset = lineCount(assets) + lineCount(prelude.lines) + lineCount(functions.lines)
	}
	lines := slices.Concat(assets, prelude.lines, functions.lines, body)
	names := slices.Concat(prelude.names, functions.names, exported, implicit.names)
	return strings.Join(lines, "\n"), names, nil
}

func (e emitter) assetBindings(decl *syntax.Import, asset modulegraph.Asset) []string {
	literal := e.assetLiteral(asset)
	if decl.SideEffectOnly && strings.EqualFold(filepath.Ext(asset.Path), ".css") && !strings.HasSuffix(decl.Path(), "?text") {
		return []string{
			`if (typeof document !== "undefined") {`,
			`  const style = document.createElement("style");`,
			"  style.textContent = " + literal + ";",
			"  document.head.appendChild(style);",
			"}",
		}
	}
	var bindings []string
	for _, name := range []*syntax.Identifier{decl.DefaultImport, decl.NamespaceImport} {
		if name != nil {
			bindings = append(bindings, "const "+name.Name+" = "+literal+";")
		}
	}
	for _, specifier := range decl.Specifiers {
		if !specifier.TypeOnly {
			bindings = append(bindings, "const "+specifier.BoundName().Name+" = "+literal+"["+quoted(specifier.Imported.Name)+"];")
		}
	}
	return bindings
}

// A key starts after an object delimiter, never after an escaped quote in a string.
var prototypeKey = regexp.MustCompile(`([,{] *)"__proto__":`)

func (e emitter) assetLiteral(asset modulegraph.Asset) string {
	if asset.Text != nil {
		return quoted(*asset.Text)
	}
	literal := string(asset.JSON)
	// Entry assets are compact JSON. Static dependencies pass through the
	// JavaScript emitter, which also normalizes Unicode escapes in keys.
	if e.reemitStaticDependency || strings.Contains(literal, `\u`) {
		program, err := syntax.Parse("const value = "+literal, lexer.Options{TypeScript: true})
		if err == nil {
			literal = e.expression(program.Body[0].(*syntax.Variable).Initializer, 0)
			if !e.reemitStaticDependency {
				var compact bytes.Buffer
				if json.Compact(&compact, []byte(literal)) == nil {
					literal = compact.String()
				}
			}
		}
	}
	return prototypeKey.ReplaceAllString(literal, `$1["__proto__"]:`)
}

func (e emitter) runtimeExportNames(node syntax.Node, explicit bool) []string {
	if !explicit && syntax.FilePrivate(node) {
		return nil
	}
	switch n := node.(type) {
	case *syntax.Variable:
		if n.Declared {
			return nil
		}
		if n.ReceiverType != nil {
			names := []string{n.GetterRuntimeName()}
			for _, accessor := range n.Accessors {
				if accessor.Accessor == "set" {
					return append(names, n.SetterRuntimeName())
				}
			}
			return names
		}
		var names []string
		for _, declarator := range n.Declarators() {
			if name, ok := declarator.Name.(*syntax.Identifier); ok && declarator.Delegate == nil {
				names = append(names, name.Name)
			}
		}
		return names
	case *syntax.Function:
		if n.Declared || n.MissingBody {
			return nil
		}
		if name := e.analysis.OverloadedFunctions[n]; name != "" {
			return []string{name}
		}
		return []string{n.RuntimeName()}
	case *syntax.Class:
		if !n.Declared || explicit && (syntax.FindAnnotation(n, "FFILibrary") != nil || syntax.FindAnnotation(n, "FFIStruct") != nil) {
			return []string{n.Name.Name}
		}
		return nil
	case *syntax.Enum:
		if n.Declared {
			return nil
		}
		return []string{n.Name.Name}
	case *syntax.Namespace:
		if n.Declared {
			return nil
		}
		return []string{n.Names[0].Name}
	default:
		return nil
	}
}
