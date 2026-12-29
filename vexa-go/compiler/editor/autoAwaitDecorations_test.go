package editor

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestSharedAutoAwaitDecorations(t *testing.T) {
	root := test.ParityDir("auto-await")
	read := func(t *testing.T, name string) []byte {
		t.Helper()
		content, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		return content
	}
	var cases []struct {
		Name       string `json:"name"`
		Dependency string `json:"dependency"`
		Range      *Range `json:"range"`
	}
	if err := json.Unmarshal(read(t, "cases.json"), &cases); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range cases {
		t.Run(fixture.Name, func(t *testing.T) {
			dir := t.TempDir()
			if fixture.Dependency != "" {
				destination := filepath.Join(dir, fixture.Dependency)
				if err := os.WriteFile(destination, read(t, fixture.Name+".dependency.input"), 0o666); err != nil {
					t.Fatal(err)
				}
			}
			doc := Open(URI(filepath.Join(dir, "main.vx")), string(read(t, fixture.Name+".input")))
			if doc.Program == nil {
				t.Fatal(doc.ParseError)
			}
			snapshot := read(t, fixture.Name+".expected")
			var expected []AutoAwaitDecoration
			if err := json.Unmarshal(snapshot, &expected); err != nil {
				t.Fatal(err)
			}
			if got := doc.AutoAwaitDecorations(fixture.Range); !reflect.DeepEqual(got, expected) {
				actual, _ := json.Marshal(got)
				t.Errorf("want %s, got %s", snapshot, actual)
			}
		})
	}
}
