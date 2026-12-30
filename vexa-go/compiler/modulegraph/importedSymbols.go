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

// Preparation and bundling must agree on every static dependency, including
// modules reached only through a named or star re-export.
func staticModuleImport(node syntax.Node) (moduleImport, bool) {
	switch statement := node.(type) {
	case *syntax.Import:
		if statement.Runtime() {
			return moduleImport{statement: statement, specifier: statement.Path()}, true
		}
	case *syntax.Export:
		if statement.From != nil && !statement.TypeOnly {
			return moduleImport{specifier: statement.Path()}, true
		}
	}
	return moduleImport{}, false
}

func (m *Module) HasRuntimeImports() bool {
	for _, node := range m.Program.Body {
		if _, ok := staticModuleImport(node); ok {
			return true
		}
	}
	return false
}

func (m *Module) imports(jsxRuntime string) []moduleImport {
	var imports []moduleImport
	if m.JavaScript != nil {
		for _, specifier := range m.JavaScript.Dependencies {
			imports = append(imports, moduleImport{specifier: specifier})
		}
	} else {
		for _, node := range m.Program.Body {
			if dependency, ok := staticModuleImport(node); ok {
				imports = append(imports, dependency)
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
