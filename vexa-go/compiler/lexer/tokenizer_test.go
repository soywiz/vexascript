package lexer

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/test"
)

func TestSharedFixtures(t *testing.T) {
	root := test.ParityDir("lexer")
	read := func(t *testing.T, name string) []byte {
		t.Helper()
		value, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	var cases []struct {
		Slug    string
		Title   string
		Options struct {
			JSX      bool
			Language string
		}
	}
	if err := json.Unmarshal(read(t, "cases.json"), &cases); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range cases {
		t.Run(fixture.Title, func(t *testing.T) {
			source := string(read(t, fixture.Slug+".input"))
			tokens, err := Tokenize(source, Options{JSX: fixture.Options.JSX, TypeScript: fixture.Options.Language == "typescript"})
			var actual any = tokens
			if err != nil {
				var failure *Error
				if !errors.As(err, &failure) {
					t.Fatal(err)
				}
				actual = struct {
					Message string `json:"message"`
					Range   Range  `json:"range"`
				}{failure.Message, failure.Range}
			}

			var want, got bytes.Buffer
			if err := json.Compact(&want, read(t, fixture.Slug+".expected")); err != nil {
				t.Fatal(err)
			}
			encoder := json.NewEncoder(&got)
			encoder.SetEscapeHTML(false)
			if err := encoder.Encode(actual); err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(bytes.TrimSpace(got.Bytes()), want.Bytes()) {
				t.Errorf("want %s\n got %s", want.Bytes(), bytes.TrimSpace(got.Bytes()))
			}
		})
	}
}
