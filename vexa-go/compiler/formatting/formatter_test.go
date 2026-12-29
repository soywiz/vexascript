package formatting

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestSharedFixtures(t *testing.T) {
	root := test.ParityDir("formatter")
	inputs, err := filepath.Glob(filepath.Join(root, "*.input"))
	if err != nil || len(inputs) == 0 {
		t.Fatalf("no formatter fixtures in %s: %v", root, err)
	}
	read := func(t *testing.T, path string) string {
		t.Helper()
		content, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(content)
	}
	for _, input := range inputs {
		base := strings.TrimSuffix(input, ".input")
		t.Run(filepath.Base(base), func(t *testing.T) {
			want := read(t, base+".expected")
			got, err := Format(read(t, input))
			if err != nil {
				t.Fatal(err)
			}
			if got != want {
				t.Errorf("want %q\n got %q", want, got)
			}
			again, err := Format(want)
			if err != nil {
				t.Fatal(err)
			}
			if again != want {
				t.Errorf("formatting twice changed %q to %q", want, again)
			}
		})
	}
}
