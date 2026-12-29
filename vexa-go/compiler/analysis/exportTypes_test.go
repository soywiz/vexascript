package analysis

import (
	"reflect"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestExportTypesOnlyKeepsInferenceAndWarnings(t *testing.T) {
	program, err := syntax.Parse(`
export function annotated(): number { return 7; }
export function inferred() { return "inferred"; }
export function warns(): number { return 1 \ 2; }
export class Example {
    method(): number { return 4; }
    get value() { return "getter"; }
}
`, lexer.Options{TypeScript: true})
	if err != nil {
		t.Fatal(err)
	}
	full := Analyze(program, Options{SkipTypeChecks: true})
	signatures := Analyze(program, Options{SkipTypeChecks: true, ExportTypesOnly: true})
	fullExports, signatureExports := full.ExportTypes(program), signatures.ExportTypes(program)
	for _, name := range []string{"annotated", "inferred", "warns", "Example"} {
		want, got := fullExports[name], signatureExports[name]
		if want.Type == "" || got.Type != want.Type || got.Function != want.Function || got.Class != want.Class {
			t.Errorf("export %s: got %q, want %q", name, got.Type, want.Type)
		}
	}
	if got := signatures.classes["Example"].Members["value"]; got == nil || got.Type != "string" {
		t.Errorf("getter inference: got %+v", got)
	}
	if got, want := signatures.LoweringWarnings(), full.LoweringWarnings(); len(want) != 1 || !reflect.DeepEqual(got, want) {
		t.Errorf("lowering warnings: got %+v, want %+v", got, want)
	}
	for index, expected := range []string{"", "string", "int"} {
		function := program.Body[index].(*syntax.Export).Declaration.(*syntax.Function)
		result := function.Body.Body[0].(*syntax.Expression).Expression
		if got := signatures.Types[result]; got != expected {
			t.Errorf("body of %s: got %q, want %q", function.Name.Name, got, expected)
		}
	}
}
