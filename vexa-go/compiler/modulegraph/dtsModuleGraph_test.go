package modulegraph

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestTripleSlashReferencePaths(t *testing.T) {
	source := []byte(`/// <reference path = " ./a " />
/// <reference path= '   ' />
/// <reference path="./a" />
/// <reference path="./b"`)
	got := extractTripleSlashReferencePaths(filepath.Join("src", "entry.d.ts"), source)
	want := []string{filepath.Join("src", "a"), filepath.Join("src", "b")}
	if !slices.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}
