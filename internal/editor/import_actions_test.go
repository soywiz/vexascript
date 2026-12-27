package editor

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExtensionImportsPreserveOrderAndOpenDocuments(t *testing.T) {
	root := t.TempDir()
	write := func(index int, name string) {
		t.Helper()
		path := filepath.Join(root, fmt.Sprintf("ext%02d.vx", index))
		if err := os.WriteFile(path, []byte("export val string."+name+" => this.length"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	// Keep duplicate extension names across a batch boundary. An unsaved
	// edit removes the earliest declaration and exposes the second one.
	for i := 0; i < 67; i++ {
		name := fmt.Sprintf("size%02d", i)
		if i == 0 || i == 2 || i == 66 {
			name = "size"
		}
		write(i, name)
	}
	opened := URI(filepath.Join(root, "ext00.vx"))
	snapshot := ParseDocument(opened, "export val string.fresh => this.length")
	workspace := Workspace{Roots: []string{root}, OpenDocument: func(uri string) *Document {
		if uri == opened {
			return snapshot
		}
		return nil
	}}
	before, after, _ := strings.Cut("const value = \"abc\".^^^length", "^^^")
	doc := Open(URI(filepath.Join(root, "main.vx")), before+after)
	check := func(expected string) {
		t.Helper()
		items := workspace.Completions(doc, Position{Character: len(before)}, "")
		origins := make(map[string]string)
		for _, item := range items {
			if item.Label == "size" || item.Label == "fresh" {
				if len(item.AdditionalTextEdits) != 1 || origins[item.Label] != "" {
					t.Fatalf("invalid auto-import %+v", item)
				}
				origins[item.Label] = item.AdditionalTextEdits[0].NewText
			}
		}
		if !strings.Contains(origins["size"], expected) || !strings.Contains(origins["fresh"], "ext00.vx") {
			t.Fatalf("unexpected import edits %v", origins)
		}
	}
	check("ext02.vx")
	write(2, "renamed")
	check("ext66.vx")
}
