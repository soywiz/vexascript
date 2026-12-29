package analysis

import (
	"fmt"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

// Parse once to isolate type checking and the storage cost per binding.
func BenchmarkContextualConstants(b *testing.B) {
	for _, tc := range []struct{ name, decl string }{
		{"exact", "const k%d: \"mono\" = \"mono\"\n"},
		{"wide", "const k%d: string = \"mono\"\n"},
		{"inferred", "const k%d = \"mono\"\n"},
	} {
		b.Run(tc.name, func(b *testing.B) {
			var text strings.Builder
			for i := 0; i < 500; i++ {
				fmt.Fprintf(&text, tc.decl, i)
			}
			ast, err := syntax.ParseForCompilation(text.String(), lexer.Options{})
			if err != nil {
				b.Fatal(err)
			}
			check := func() {
				if a := Analyze(ast, Options{}); len(a.Issues) > 0 {
					b.Fatal(a.Issues[0])
				}
			}
			check()
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				check()
			}
		})
	}
}
