package modulegraph

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ImportDiagnostics struct {
	MissingModules []analysis.Issue
	MissingExports []analysis.Issue
}

// DiagnoseImports checks source declarations, taking open editor files before disk.
func (d *EditorDeclarations) DiagnoseImports(path string, program *syntax.Program, openProgram func(string) (*syntax.Program, bool)) ImportDiagnostics {
	var issues ImportDiagnostics
	sources := d.resolver(path, program, openProgram)
	paths := sources.importPaths(path)
	for _, statement := range program.Body {
		decl, ok := statement.(*syntax.Import)
		if !ok {
			continue
		}
		specifier := decl.Path()
		if paths.Mappings[specifier] == "" {
			ambient := sources.projectAmbientTypes(path)
			if ambient.module(specifier) != nil {
				for _, binding := range decl.Specifiers {
					if found := ambient.namedExport(path, specifier, binding.Imported.Name, make(map[declarationKey]bool)); !found.exists() {
						issues.missingExport(specifier, binding.Imported)
					}
				}
				continue
			}
			if IsNodeBuiltin(specifier) {
				continue
			}
		}
		entry, packageImport := sources.declarationImportEntry(path, specifier, paths)
		if entry == "" {
			if runtime, _ := resolve(path, specifier, paths, false); runtime == "" {
				if ambient := ambientModule(program, specifier); ambient != nil {
					for _, binding := range decl.Specifiers {
						if !moduleBodyDeclares(ambient, binding.Imported.Name) {
							issues.missingExport(specifier, binding.Imported)
						}
					}
				} else {
					issues.MissingModules = append(issues.MissingModules, analysis.Issue{
						Code: analysis.CodeImportModuleNotFound, Message: fmt.Sprintf("Cannot find module '%s'", specifier), Range: decl.From.Location(),
					})
					for _, binding := range decl.Specifiers {
						issues.missingExport(specifier, binding.Imported)
					}
				}
			}
			continue
		}
		if len(decl.Specifiers) == 0 {
			continue
		}
		if !packageImport && isAsset(specifier, entry) {
			if asset, ok := loadAsset(specifier, entry); ok {
				for _, binding := range decl.Specifiers {
					if _, found := asset.exportedField(binding.Imported.Name); !found {
						issues.missingExport(specifier, binding.Imported)
					}
				}
			}
			continue
		}
		if sources.program(entry) == nil {
			continue
		}
		for _, binding := range decl.Specifiers {
			name := binding.Imported.Name
			if found := sources.exportedDeclaration(entry, name, make(map[declarationKey]bool)); !found.exists() {
				issues.missingExport(specifier, binding.Imported)
			}
		}
	}
	return issues
}

func (issues *ImportDiagnostics) missingExport(specifier string, name *syntax.Identifier) {
	issues.MissingExports = append(issues.MissingExports, analysis.Issue{
		Code: analysis.CodeImportMissingExport, Message: fmt.Sprintf("Module '%s' has no exported symbol '%s'", specifier, name.Name), Range: name.Location(),
	})
}

func ambientModule(program *syntax.Program, specifier string) *syntax.Block {
	for _, statement := range program.Body {
		if module, ok := statement.(*syntax.Namespace); ok && module.ExternalModule != nil {
			name := module.ExternalModule.Value.(lexer.Text).String()
			prefix, suffix, wildcard := strings.Cut(name, "*")
			if name == specifier || wildcard && len(specifier) >= len(prefix)+len(suffix) &&
				strings.HasPrefix(specifier, prefix) && strings.HasSuffix(specifier, suffix) {
				return module.Body
			}
		}
	}
	return nil
}

func moduleBodyDeclares(body *syntax.Block, name string) bool {
	for _, statement := range body.Body {
		if export, ok := statement.(*syntax.Export); ok {
			if export.Specifiers != nil {
				for _, binding := range *export.Specifiers {
					if binding.Exported.Name == name {
						return true
					}
				}
			}
			statement = export.Declaration
		}
		if declaresName(statement, name) {
			return true
		}
	}
	return false
}
