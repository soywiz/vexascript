package editor

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestSharedMatchActions(t *testing.T) {
	root := test.ParityDir("match-actions")
	inputs, err := filepath.Glob(filepath.Join(root, "*.input"))
	if err != nil || len(inputs) == 0 {
		t.Fatalf("no match action fixtures in %s: %v", root, err)
	}
	read := func(t *testing.T, path string) []byte {
		t.Helper()
		content, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return content
	}
	for _, input := range inputs {
		base := strings.TrimSuffix(input, ".input")
		t.Run(filepath.Base(base), func(t *testing.T) {
			before, after, found := strings.Cut(string(read(t, input)), "^^^")
			if !found || strings.Contains(after, "^^^") {
				t.Fatal("expected exactly one cursor marker")
			}
			prefix := utf16.Encode([]rune(before))
			position := sourceOffsetRange(prefix, len(prefix), len(prefix)).Start
			document := Open("file:///demo.vx", before+after)
			if document.Program == nil {
				t.Fatal(document.ParseError)
			}
			var expected []CodeAction
			if err := json.Unmarshal(read(t, base+".expected"), &expected); err != nil {
				t.Fatal(err)
			}
			actual := document.matchCodeActions(utf16.Encode([]rune(document.Source)), position)
			if len(actual) == 0 && len(expected) == 0 {
				return
			}
			if !reflect.DeepEqual(actual, expected) {
				want, _ := json.MarshalIndent(expected, "", "  ")
				got, _ := json.MarshalIndent(actual, "", "  ")
				t.Errorf("want %s\n got %s", want, got)
			}
		})
	}
}
