package mcp

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
)

func TestApplyWorkspaceEdit(t *testing.T) {
	fixture := func(name string) string {
		t.Helper()
		data, err := os.ReadFile(filepath.Join("..", "..", "..", "testFixtures", "parity", "mcp-project", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	path := filepath.Join(t.TempDir(), "rename.vx")
	uri := editor.URI(path)
	original := fixture("unordered.vx")
	value := func(start int) editor.Edit {
		return editor.Edit{Range: editor.Range{Start: editor.Position{Character: start}, End: editor.Position{Character: start + 1}}, NewText: "value"}
	}
	// The emoji before the first x occupies two UTF-16 code units.
	edits := []editor.Edit{value(33), value(18)}
	check := func(expected string) {
		t.Helper()
		got, err := os.ReadFile(path)
		if err != nil || string(got) != expected {
			t.Fatalf("after edit: %q, err=%v", got, err)
		}
	}
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	// Two URIs for the same file force a conflict at the second write.
	alias := strings.Replace(uri, "/rename.vx", "/%72ename.vx", 1)
	changes := map[string][]editor.Edit{uri: edits, alias: edits}
	if _, err := applyWorkspaceEdit(&editor.WorkspaceEdit{Order: []string{uri, alias}, Changes: changes}); err == nil {
		t.Fatal("expected conflicting writes to fail")
	}
	check(original)
	delete(changes, alias)
	if _, err := applyWorkspaceEdit(&editor.WorkspaceEdit{Order: []string{uri}, Changes: changes}); err != nil {
		t.Fatal(err)
	}
	check(fixture("renamed-unordered.expected"))
}
