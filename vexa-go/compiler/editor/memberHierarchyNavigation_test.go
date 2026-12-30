package editor

import (
	"os"
	"path/filepath"
	"testing"
)

func TestOperatorHierarchyOnlyParsesCandidates(t *testing.T) {
	root := t.TempDir()
	path := func(name string) string { return filepath.Join(root, name+".vx") }
	for name, source := range map[string]string{
		"base":  "class Point { operator+(other: Point): Point { return this } }",
		"child": "import { Point } from './base.vx'\nclass Child extends Point { override operator +(other: Point): Point { return this } }",
		"other": "class Other { run(): void {} }",
	} {
		if err := os.WriteFile(path(name), []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	base, err := FromDisk(path("base"))
	if err != nil {
		t.Fatal(err)
	}
	h := newMethodHierarchy(Workspace{Roots: []string{root}}, base)
	target := h.declaredTypes(path("base"))[0].method("operator+")
	got := h.implementations(target)
	if len(got) != 2 || got[1].URI != URI(path("child")) {
		t.Fatalf("missing operator override: %v", got)
	}
	if h.documents[path("other")] != nil {
		t.Error("parsed a file that cannot declare the selected method")
	}
	if h.documents[path("child")].Analysis != nil {
		t.Error("type-checked a candidate during a syntax-only hierarchy search")
	}
}
