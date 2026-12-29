package syntax

import (
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

func TestFormattingPreservesNestedGenericCloserRanges(t *testing.T) {
	const source = "let nested:Outer<Middle<Inner<Value>>>=source"
	program, err := ParseForFormatting(source, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	declaration := program.Body[0].(*Variable)
	annotation := declaration.TypeAnnotation
	if annotation == nil || annotation.Name != "Outer<Middle<Inner<Value>>>" {
		t.Fatalf("unexpected type annotation: %+v", annotation)
	}
	assignment := strings.IndexByte(source, '=')
	if annotation.Range.End.Offset != assignment || declaration.Initializer.Location().Start.Offset != assignment+1 {
		t.Fatalf("unexpected positions around assignment: type %v, initializer %v", annotation.Range, declaration.Initializer.Location())
	}
}
