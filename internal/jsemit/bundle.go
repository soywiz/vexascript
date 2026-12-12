package jsemit

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/modulegraph"
	"github.com/soywiz/vexascript/internal/syntax"
)

func Bundle(graph *modulegraph.Graph, nodePlatform, conservative bool) string {
	var out strings.Builder
	external := "__vexaMissingExternal"
	if nodePlatform {
		external = "__vexaExternalRequire"
		out.WriteString("import { createRequire as __vexaCreateRequire } from \"node:module\";\n")
		out.WriteString("const __vexaExternalRequire = __vexaCreateRequire(import.meta.url);\n")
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
	for index, module := range graph.Modules {
		if index > 0 {
			out.WriteString(",\n")
		}
		code, names := moduleCode(module, conservative)
		if module == graph.Entry {
			exported = names
		}
		writeModule(&out, module.ID, displayFilename(root, module.Path), code)
	}

	out.WriteString("\n};\n")
	out.WriteString(strings.ReplaceAll(vexascript.BundleRuntime, "__VEXA_EXTERNAL__", external))
	fmt.Fprintf(&out, "const __vexaEntry = await __vexaAwaitModule(%q);\n", graph.Entry.ID)
	writeExports(&out, exported)
	return out.String()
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

func writeModule(out *strings.Builder, id, filename, code string) {
	fmt.Fprintf(out, `%q: async function (module, exports, __requireFrom) {
  const require = (specifier) => __requireFrom(%q, specifier);
  const __vexaImport = (specifier) => __vexaImportFrom(%q, specifier);
  require.resolve = (specifier) => specifier;
  const __filename = %s;
  const __dirname = %s;
`, id, id, id, quoted(filename), quoted(filepath.ToSlash(filepath.Dir(filename))))
	for line := range strings.SplitSeq(code, "\n") {
		if line != "" {
			out.WriteString("  " + line)
		}
		out.WriteByte('\n')
	}
	out.WriteByte('}')
}

func writeExports(out *strings.Builder, names []string) {
	var clause []string
	seen := make(map[string]bool)
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		fmt.Fprintf(out, "const __vexa_export_%s = __vexaEntry[%q];\n", name, name)
		clause = append(clause, "__vexa_export_"+name+" as "+name)
	}
	if len(clause) == 0 {
		out.WriteString("export {};")
	} else {
		fmt.Fprintf(out, "export { %s };", strings.Join(clause, ", "))
	}
}

func moduleCode(module *modulegraph.Module, conservative bool) (string, []string) {
	e := newEmitter(module.Analysis)
	e.conservative = conservative
	e.importedExtensions = module.ImportedExtensions
	var body, exported, implicit []string
	for _, statement := range module.Program.Body {
		if dependency, ok := statement.(*syntax.Import); ok {
			if asset, exists := module.Assets[dependency]; exists {
				literal := string(asset.JSON)
				if asset.Text != nil {
					literal = quoted(*asset.Text)
				}
				body = append(body, "const "+dependency.DefaultImport.Name+" = "+literal+";")
				continue
			}
			code := e.importCode(dependency, true, false)
			if code != "" {
				body = append(body, code)
			}
			continue
		}
		declaration := statement
		explicit := false
		if export, ok := statement.(*syntax.Export); ok {
			declaration = export.Declaration
			explicit = true
		}
		body = append(body, e.statement(declaration))
		for _, name := range runtimeExportNames(declaration) {
			if explicit {
				exported = append(exported, name)
				body = append(body, exportAssignment(name))
			} else {
				implicit = append(implicit, name)
			}
		}
	}
	for _, name := range implicit {
		exported = append(exported, name)
		body = append(body, exportAssignment(name))
	}
	return strings.Join(body, "\n"), exported
}

func runtimeExportNames(node syntax.Node) []string {
	switch n := node.(type) {
	case *syntax.Variable:
		if n.Delegate != nil {
			return nil
		}
		if n.ReceiverType != nil {
			return []string{n.GetterRuntimeName()}
		}
		var names []string
		for _, name := range syntax.BindingIdentifiers(n.Name) {
			names = append(names, name.Name)
		}
		return names
	case *syntax.Function:
		return []string{n.RuntimeName()}
	case *syntax.Class:
		return []string{n.Name.Name}
	case *syntax.Enum:
		return []string{n.Name.Name}
	case *syntax.Namespace:
		return []string{n.Names[0].Name}
	default:
		return nil
	}
}

func exportAssignment(name string) string { return "exports." + name + " = " + name + ";" }
