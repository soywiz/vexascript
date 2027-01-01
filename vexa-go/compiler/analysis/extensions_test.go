package analysis

import (
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestNumericExtensionReceivers(t *testing.T) {
	program, err := syntax.Parse(`
fun number.twice(): number => this * 2
fun int.onlyInt(): int => this
val bits = 29 & 3
val decimal = 2.5
bits.twice()
decimal.twice()
`, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	result := Analyze(program, Options{TrackScopes: true})
	if len(result.Issues) != 0 {
		t.Errorf("unexpected diagnostics: %+v", result.Issues)
	}
	if len(result.Calls) != 2 {
		t.Fatalf("expected two calls, got %d", len(result.Calls))
	}
	for _, call := range result.Calls {
		receiver := call.Callee.(*syntax.Member).Object
		filter := result.ExtensionFilter(receiver)
		if !filter(*result.extensions["number.twice"][0]) {
			t.Errorf("missing number extension on %s", result.Types[receiver])
		}
		if filter(*result.extensions["int.onlyInt"][0]) != (result.Types[receiver] == "int") {
			t.Errorf("incorrect int extension on %s", result.Types[receiver])
		}
	}
}
