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
	workspace := Workspace{Roots: []string{root}, Imports: &ImportIndex{}, OpenDocument: func(uri string) *Document {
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

func TestImportIndexRefreshesDiskAndOpenBuffers(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "main.vx")
	api := filepath.Join(root, "api.vx")
	fresh := filepath.Join(root, "fresh.vx")
	write := func(path, source string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(api, "class First")
	buffers := make(map[string]*Document)
	w := Workspace{Roots: []string{root}, Imports: &ImportIndex{}, OpenDocument: func(uri string) *Document { return buffers[uri] }}
	check := func(want string) {
		t.Helper()
		var names []string
		for _, module := range w.importSources(path) {
			for _, symbol := range module.symbols {
				names = append(names, symbol.Name)
			}
		}
		if got := strings.Join(names, ","); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
	check("First")
	first := w.Imports.entries[api]
	check("First")
	if first == nil || w.Imports.entries[api] != first {
		t.Fatal("unchanged declarations were not reused")
	}
	info, err := os.Stat(api)
	if err != nil {
		t.Fatal(err)
	}
	replacement := filepath.Join(root, "replacement")
	write(replacement, "class Other")
	if err := os.Chtimes(replacement, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, api); err != nil {
		t.Fatal(err)
	}
	check("Other")
	for _, file := range []string{api, fresh, filepath.Join(root, "..", "outside.vx"), filepath.Join(root, ".hidden", "skip.vx"), filepath.Join(root, "node_modules", "skip.vx"), filepath.Join(root, "skip.ts")} {
		uri := URI(file)
		w.OpenURIs = append(w.OpenURIs, uri)
		buffers[uri] = ParseDocument(uri, "class Open")
	}
	check("Open,Open")
	w.OpenURIs = nil
	clear(buffers)
	check("Other")
	if err := os.Remove(api); err != nil {
		t.Fatal(err)
	}
	check("")
	if len(w.Imports.entries) != 0 {
		t.Fatal("deleted files remained indexed")
	}
}
