package jsemit

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func extensionRuntimeNames(extensions []*analysis.Extension) []string {
	var names []string
	for _, extension := range extensions {
		names = append(names, extension.RuntimeName)
		if extension.Setter != "" {
			names = append(names, extension.Setter)
		}
	}
	return names
}

func quoted(value string) string {
	text, err := Stringify(value)
	if err != nil {
		panic(err)
	}
	return string(text)
}

func rewriteImportPath(path string, rewrite bool) string {
	if rewrite && (strings.HasPrefix(path, "./") || strings.HasPrefix(path, "../")) {
		for _, suffix := range []string{".vx", ".ts", ".tsx", ".mts"} {
			if before, found := strings.CutSuffix(path, suffix); found {
				extension := ".js"
				if suffix == ".mts" {
					extension = ".mjs"
				}
				path = before + extension
				break
			}
		}
	}
	return path
}

func (e emitter) importCode(decl *syntax.Import, commonJS, rewrite bool) string {
	if !decl.Runtime() {
		return ""
	}
	source := quoted(rewriteImportPath(decl.Path(), rewrite))
	var names []string
	for _, binding := range decl.Specifiers {
		if binding.TypeOnly {
			continue
		}
		if overloads := e.analysis.ImportedOverloads[binding.BoundName()]; len(overloads) > 0 {
			for _, overload := range overloads {
				name := overload.Exported
				if overload.Exported != overload.Local {
					if commonJS {
						name += ": " + overload.Local
					} else {
						name += " as " + overload.Local
					}
				}
				names = append(names, name)
			}
			continue
		}
		if extensions := e.analysis.ImportedExtensions[binding.BoundName().Name]; len(extensions) > 0 {
			names = append(names, extensionRuntimeNames(extensions)...)
			continue
		}
		name := binding.Imported.Name
		if binding.Local != nil {
			if commonJS {
				name += ": " + binding.Local.Name
			} else {
				name += " as " + binding.Local.Name
			}
		}
		names = append(names, name)
	}
	if !commonJS {
		if decl.SideEffectOnly {
			return "import " + source + ";"
		}
		var groups []string
		if decl.DefaultImport != nil {
			groups = append(groups, decl.DefaultImport.Name)
		}
		if decl.NamespaceImport != nil {
			groups = append(groups, "* as "+decl.NamespaceImport.Name)
		}
		if len(names) > 0 {
			groups = append(groups, "{ "+strings.Join(names, ", ")+" }")
		}
		return "import " + strings.Join(groups, ", ") + " from " + source + ";"
	}

	require := "require(" + source + ")"
	if decl.SideEffectOnly {
		return require + ";"
	}
	object := require
	var lines []string
	if decl.DefaultImport != nil || decl.NamespaceImport != nil {
		object = fmt.Sprintf("__vexa_import_%d", *e.generated)
		*e.generated++
		lines = append(lines, "const "+object+" = "+require+";")
	}
	if decl.DefaultImport != nil {
		lines = append(lines, "const "+decl.DefaultImport.Name+" = "+object+" && "+object+".__esModule ? "+object+".default : "+object+";")
	}
	if decl.NamespaceImport != nil {
		lines = append(lines, "const "+decl.NamespaceImport.Name+" = "+object+";")
	}
	if len(names) > 0 {
		lines = append(lines, "const { "+strings.Join(names, ", ")+" } = "+object+";")
	}
	return strings.Join(lines, "\n")
}
