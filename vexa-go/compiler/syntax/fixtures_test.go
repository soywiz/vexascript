package syntax

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestDynamicImportDiscoveryHint(t *testing.T) {
	for _, test := range []struct {
		source string
		want   bool
	}{
		{`import "./dependency"`, false},
		{`const lazy = import("./dependency")`, true},
	} {
		program, err := Parse(test.source, lexer.Options{TypeScript: true})
		if err != nil {
			t.Fatal(err)
		}
		if got := program.MayContainDynamicImports(); got != test.want {
			t.Errorf("MayContainDynamicImports(%q) = %t, want %t", test.source, got, test.want)
		}
	}
}

func TestCompilationDefersSourceTokens(t *testing.T) {
	const source = "// declaration\nconst first = 'value';\nconst second = first;"
	options := lexer.Options{TypeScript: true}
	eager, err := Parse(source, options)
	if err != nil {
		t.Fatal(err)
	}
	deferred, err := ParseForCompilation(source, options)
	if err != nil {
		t.Fatal(err)
	}
	if deferred.MayContainDynamicImports() || deferred.tokens != nil || deferred.lazyTokens == nil || deferred.lazyTokens.tokens.Len() != 0 {
		t.Fatal("compilation should preserve the import hint without keeping source tokens")
	}
	for index, name := range []string{"first declaration", "second declaration"} {
		span := eager.Body[index].Location()
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			first, last, found := deferred.BoundaryTokens(span)
			wantFirst, wantLast, wantFound := eager.BoundaryTokens(span)
			if !found || !wantFound || !reflect.DeepEqual(first, wantFirst) || !reflect.DeepEqual(last, wantLast) {
				t.Fatalf("got tokens %v and %v, want %v and %v", first, last, wantFirst, wantLast)
			}
		})
	}
}

func TestSharedFixtures(t *testing.T) {
	root := test.ParityDir("parser")
	inputs, err := filepath.Glob(filepath.Join(root, "*.input"))
	if err != nil || len(inputs) == 0 {
		t.Fatalf("no parser fixtures in %s: %v", root, err)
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
			extension := filepath.Ext(base)
			program, err := Parse(string(read(t, input)), lexer.Options{TypeScript: extension == ".ts" || extension == ".tsx", JSX: extension == ".tsx" || extension == ".vx"})
			if err != nil {
				t.Fatal(err)
			}
			actual, err := json.MarshalIndent(program, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			expected := read(t, base+".expected")
			var want, got any
			if err := json.Unmarshal(expected, &want); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(actual, &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("want %s\n got %s", expected, actual)
			}
		})
	}
}
