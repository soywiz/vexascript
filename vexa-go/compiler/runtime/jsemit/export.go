package jsemit

import (
	"fmt"
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (e emitter) exportCode(decl *syntax.Export) string {
	if decl.TypeOnly {
		return ""
	}
	from := ""
	if decl.From != nil {
		from = " from " + quoted(rewriteImportPath(decl.Path(), e.options.RewriteImports))
	}
	switch {
	case decl.ExportAll:
		clause := "*"
		if decl.NamespaceExport != nil {
			clause += " as " + decl.NamespaceExport.Name
		}
		return "export " + clause + from + ";"
	case decl.Specifiers != nil:
		names := make([]string, 0, len(*decl.Specifiers))
		for _, specifier := range *decl.Specifiers {
			local := specifier.LocalName()
			if decl.From != nil && !specifier.TypeOnly {
				if extensions := e.analysis.ReexportedExtensions[specifier]; len(extensions) > 0 {
					names = append(names, extensionRuntimeNames(extensions)...)
					continue
				}
			}
			if local != specifier.Exported.Name {
				local += " as " + specifier.Exported.Name
			}
			names = append(names, local)
		}
		return "export { " + strings.Join(names, ", ") + " }" + from + ";"
	case decl.Declaration != nil:
		if expr, ok := decl.Declaration.(*syntax.Expression); ok && decl.Default {
			if class, ok := expr.Expression.(*syntax.Class); ok && class.Name == nil {
				return "export default " + e.classWithName(class, "default") + ";"
			}
		}
		if property, ok := decl.Declaration.(*syntax.Variable); ok && property.ReceiverType != nil && !property.Declared && !decl.Default {
			return e.extensionProperty(property, "export ")
		}
		code := e.statement(decl.Declaration)
		if code == "" {
			return ""
		}
		if decl.Default {
			if class, ok := decl.Declaration.(*syntax.Class); ok && strings.HasPrefix(code, "let ") {
				return code + "\nexport default " + annotatedName(class, class.Name.Name) + ";"
			}
			return "export default " + code
		}
		return "export " + code
	default:
		return ""
	}
}

func (e emitter) commonJSExport(decl *syntax.Export, hoisted *moduleSection) (string, []string) {
	if decl.TypeOnly {
		return "", nil
	}
	var lines, names []string
	switch {
	case decl.NamespaceExport != nil:
		if decl.From == nil {
			return "", nil
		}
		temporary, assignment := e.exportRequire(decl.Path(), "__vexa_export")
		name := decl.NamespaceExport.Name
		return assignment + "\nexports." + name + " = " + temporary + ";", []string{name}
	case decl.ExportAll:
		temporary, assignment := e.exportRequire(decl.Path(), "__vexa_export_all")
		return assignment + "\nfor (const __vexa_export_key in " + temporary + ") {\n" +
			"if (__vexa_export_key !== \"default\" && __vexa_export_key !== \"__esModule\") {\n" +
			"exports[__vexa_export_key] = " + temporary + "[__vexa_export_key];\n" +
			"}\n}", nil
	case decl.Specifiers != nil:
		prefix := ""
		if decl.From != nil {
			temporary, assignment := e.exportRequire(decl.Path(), "__vexa_export")
			lines = append(lines, assignment)
			prefix = temporary + "."
		}
		for _, specifier := range *decl.Specifiers {
			if !specifier.TypeOnly {
				name := specifier.Exported.Name
				if decl.From != nil && len(e.analysis.ReexportedExtensions[specifier]) > 0 {
					for _, runtimeName := range extensionRuntimeNames(e.analysis.ReexportedExtensions[specifier]) {
						names = append(names, runtimeName)
						lines = append(lines, "exports."+runtimeName+" = "+prefix+runtimeName+";")
					}
					continue
				}
				names = append(names, name)
				lines = append(lines, "exports."+name+" = "+prefix+specifier.LocalName()+";")
			}
		}
	case decl.Default:
		expression, ok := decl.Declaration.(*syntax.Expression)
		if ok {
			lines = []string{"exports.default = " + e.namedInitializer(expression.Expression, "default") + ";"}
		} else {
			lines = []string{e.mappedStatement(decl.Declaration)}
			bindings := e.runtimeExportNames(decl.Declaration, true)
			if len(bindings) == 0 {
				return lines[0], nil
			}
			lines = append(lines, "exports.default = "+annotatedName(decl.Declaration, bindings[0])+";")
			names = append(names, bindings...)
		}
		names = append(names, "default")
	default:
		code := e.mappedStatement(decl.Declaration)
		if code == "" {
			return "", nil
		}
		lines = []string{code}
		names = e.runtimeExportNames(decl.Declaration, true)
		for _, name := range names {
			lines = append(lines, "exports."+name+" = "+annotatedName(decl.Declaration, name)+";")
		}
	}
	if slices.Contains(names, "default") {
		lines = append(lines, "exports.__esModule = true;")
	}
	// A cyclic require can observe this module before its first import returns.
	if _, ok := decl.Declaration.(*syntax.Function); ok && hoisted != nil {
		hoisted.lines = append(hoisted.lines, lines[1:]...)
		hoisted.names = append(hoisted.names, names...)
		return lines[0], nil
	}
	return strings.Join(lines, "\n"), names
}

func (e emitter) exportRequire(path, prefix string) (string, string) {
	name := fmt.Sprintf("%s_%d", prefix, *e.generated)
	*e.generated++
	return name, "const " + name + " = require(" + quoted(path) + ");"
}
