package analysis

import (
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestOverloadSignaturesShareOneImplementation(t *testing.T) {
	for _, ts := range []bool{false, true} {
		program, err := syntax.Parse(`function choose(value: number): number;
function choose(value: string): string;
function choose(value: number|string) { return value }
const a = choose(1)
const b = choose("word")
const c = choose(true)`, lexer.Options{TypeScript: ts})
		if err != nil {
			t.Fatal(err)
		}
		result := Analyze(program, Options{})
		invalid := program.Body[5].(*syntax.Variable).Initializer.(*syntax.Call)
		if len(result.Issues) != 2 || result.Issues[0].Code != CodeCallArgumentTypeMismatch || result.Issues[0].Range != invalid.Args[0].Location() {
			t.Errorf("TypeScript=%v, expected only the boolean argument mismatch, got %+v", ts, result.Issues)
		}
		impl := program.Body[2].(*syntax.Function)
		for i, typ := range []string{"number", "string"} {
			call := program.Body[i+3].(*syntax.Variable).Initializer.(*syntax.Call)
			if got := result.Types[call]; got != typ {
				t.Errorf("TypeScript=%v, call %d expected %s, got %q", ts, i, typ, got)
			}
			if result.OverloadedCalls[call].RuntimeName != "" || result.OverloadedFunctions[impl] != "" {
				t.Errorf("TypeScript=%v, the single implementation must keep its original name", ts)
			}
		}
	}
}
