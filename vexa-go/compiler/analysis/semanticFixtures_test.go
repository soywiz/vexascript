package analysis

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

type fixtureDiagnostic struct {
	Message string `json:"message"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
}

func TestSharedSemanticDiagnostics(t *testing.T) {
	root := test.ParityDir("semantics")
	inputs, err := filepath.Glob(filepath.Join(root, "*.input"))
	if err != nil || len(inputs) == 0 {
		t.Fatalf("no semantic fixtures in %s: %v", root, err)
	}
	defaultSnapshot, err := os.ReadFile(filepath.Join(root, "no-diagnostics.expected"))
	if err != nil {
		t.Fatal(err)
	}
	jsxConfig, err := os.ReadFile(filepath.Join(root, "jsx.json"))
	if err != nil {
		t.Fatal(err)
	}
	var jsxFixtures []string
	if err := json.Unmarshal(jsxConfig, &jsxFixtures); err != nil {
		t.Fatal(err)
	}
	for _, input := range inputs {
		base := strings.TrimSuffix(input, ".input")
		t.Run(filepath.Base(base), func(t *testing.T) {
			source, err := os.ReadFile(input)
			if err != nil {
				t.Fatal(err)
			}
			jsx := slices.Contains(jsxFixtures, filepath.Base(base))
			program, err := syntax.Parse(string(source), lexer.Options{JSX: jsx})
			if err != nil {
				t.Fatal(err)
			}
			actual := make([]fixtureDiagnostic, 0)
			for _, issue := range Analyze(program, Options{}).Issues {
				actual = append(actual, fixtureDiagnostic{issue.Message, issue.Range.Start.Line, issue.Range.Start.Column})
			}
			snapshot, err := os.ReadFile(base + ".expected")
			if errors.Is(err, os.ErrNotExist) {
				snapshot = defaultSnapshot
			} else if err != nil {
				t.Fatal(err)
			}
			var expected []fixtureDiagnostic
			if err := json.Unmarshal(snapshot, &expected); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(actual, expected) {
				got, _ := json.Marshal(actual)
				t.Errorf("want %s, got %s", snapshot, got)
			}
			if len(expected) > 0 {
				unchecked := Analyze(program, Options{SkipTypeChecks: true})
				if len(unchecked.Issues) > 0 {
					t.Errorf("unchecked analysis reported semantic issues: %v", unchecked.Issues)
				}
			}
		})
	}
}
