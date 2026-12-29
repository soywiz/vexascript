package modulegraph

import (
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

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
