package lexer

import (
	"reflect"
	"slices"
	"testing"
)

func TestCompactTokenBufferMatchesFlatTokens(t *testing.T) {
	source := "#!/usr/bin/env node\r\n/** 🧪 */\r\n" +
		"const pattern = /a[\\/]/gi;\n" +
		"const template = `prefix ${require('./text')}`;\n" +
		"const element = <i label=\"\\uD800\">{template}</i>;"
	options := Options{JSX: true, TypeScript: true}
	flat, err := Tokenize(source, options)
	if err != nil {
		t.Fatal(err)
	}
	packed, err := TokenizeBuffer(source, options)
	if err != nil {
		t.Fatal(err)
	}
	if packed.Len() != len(flat) {
		t.Fatalf("packed buffer has %d tokens, want %d", packed.Len(), len(flat))
	}
	for index, expected := range flat {
		actual := packed.At(index)
		if !reflect.DeepEqual(actual, expected) {
			t.Errorf("token %d differs: got %+v, want %+v", index, actual, expected)
		}
		if packed.KindAt(index) != expected.Kind || !slices.Equal(packed.TextAt(index), expected.Value) ||
			packed.StartAt(index) != expected.Range.Start || packed.EndAt(index) != expected.Range.End {
			t.Errorf("packed accessors differ at token %d", index)
		}
	}
	if got := packed.Slice(1, packed.Len()-1); !reflect.DeepEqual(got, flat[1:len(flat)-1]) {
		t.Error("token slice differs")
	}
}
