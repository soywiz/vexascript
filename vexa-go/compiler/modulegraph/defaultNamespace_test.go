package modulegraph

import (
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestPackageDefaultNamespace(t *testing.T) {
	for name, declarations := range map[string]string{
		"assignment": `export = Api;
export as namespace Api;
declare namespace Api {
    type Pair = & { a: string } & { b: number };
    function render(): void;
}`,
		"umd": `export as namespace Api;
export declare function render(): void;
declare function hidden(): void;`,
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			entry := filepath.Join(root, "node_modules", "pkg", "index.d.ts")
			sources := newDeclarationSources()
			sources.programs[sources.identity(entry)] = syntax.ParseDeclarations(declarations)
			sources.importEntries[declarationKey{root, "pkg"}] = declarationImport{path: entry, packageImport: true}
			consumer, err := syntax.Parse("import lib from \"pkg\"\nlib.render()\nlib.hidden()", lexer.Options{})
			if err != nil {
				t.Fatal(err)
			}
			values, types := sources.imports(filepath.Join(root, "main.vx"), consumer)
			lib := types["lib"]
			if lib.Namespace == nil || lib.Namespace("render").Declaration == nil {
				t.Fatal("missing exported namespace member")
			}
			result := analysis.Analyze(consumer, analysis.Options{Imports: values, Types: types})
			if len(result.Issues) != 1 || result.Issues[0].Code != analysis.CodeMissingMember || result.Issues[0].Message != "Property 'hidden' does not exist on type 'lib'" {
				t.Fatalf("expected one error on lib.hidden(), got %+v", result.Issues)
			}
		})
	}
}
