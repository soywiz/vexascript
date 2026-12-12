package jsemit

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/analysis"
	"github.com/soywiz/vexascript/internal/syntax"
)

func Bundle(program *syntax.Program, result *analysis.Result, sourcePath string, nodePlatform bool) string {
	e := emitter{types: result.Types}
	var body, exported, implicit []string
	for _, statement := range program.Body {
		declaration := statement
		explicit := false
		if export, ok := statement.(*syntax.Export); ok {
			declaration = export.Declaration
			explicit = true
		}
		body = append(body, e.statement(declaration))
		name := runtimeExportName(declaration)
		if name == "" {
			continue
		}
		if explicit {
			exported = append(exported, name)
			body = append(body, exportAssignment(name))
		} else {
			implicit = append(implicit, name)
		}
	}
	for _, name := range implicit {
		exported = append(exported, name)
		body = append(body, exportAssignment(name))
	}

	var out strings.Builder
	external := "__vexaMissingExternal"
	if nodePlatform {
		external = "__vexaExternalRequire"
		out.WriteString("import { createRequire as __vexaCreateRequire } from \"node:module\";\n")
		out.WriteString("const __vexaExternalRequire = __vexaCreateRequire(import.meta.url);\n")
	}
	out.WriteString(`const __vexaDependencyMaps = {
"__vexa_entry__": {}
};
const __vexaModules = {
"__vexa_entry__": async function (module, exports, __requireFrom) {
  const require = (specifier) => __requireFrom("__vexa_entry__", specifier);
  const __vexaImport = (specifier) => __vexaImportFrom("__vexa_entry__", specifier);
  require.resolve = (specifier) => specifier;
`)
	filename, _ := Stringify(filepath.Base(sourcePath))
	fmt.Fprintf(&out, "  const __filename = %s;\n  const __dirname = \".\";\n", filename)
	for _, statement := range body {
		for line := range strings.SplitSeq(statement, "\n") {
			fmt.Fprintf(&out, "  %s\n", line)
		}
	}
	out.WriteString("}\n};\n")
	out.WriteString(strings.ReplaceAll(vexascript.BundleRuntime, "__VEXA_EXTERNAL__", external))
	out.WriteString("const __vexaEntry = await __vexaAwaitModule(\"__vexa_entry__\");\n")

	var clause []string
	seen := make(map[string]bool)
	for _, name := range exported {
		if seen[name] {
			continue
		}
		seen[name] = true
		fmt.Fprintf(&out, "const __vexa_export_%s = __vexaEntry[%q];\n", name, name)
		clause = append(clause, "__vexa_export_"+name+" as "+name)
	}
	if len(clause) == 0 {
		out.WriteString("export {};")
	} else {
		fmt.Fprintf(&out, "export { %s };", strings.Join(clause, ", "))
	}
	return out.String()
}

func runtimeExportName(node syntax.Node) string {
	switch n := node.(type) {
	case *syntax.Variable:
		return n.Name.Name
	case *syntax.Function:
		return n.Name.Name
	default:
		return ""
	}
}

func exportAssignment(name string) string { return "exports." + name + " = " + name + ";" }
