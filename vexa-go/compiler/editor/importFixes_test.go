package editor

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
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

func TestWorkspaceSourcesPreserveDirectoryOrder(t *testing.T) {
	root := t.TempDir()
	write := func(name string) string {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("node_modules/skip.vx")
	write(".hidden/skip.vx")
	want := []string{write("first.vx"), write("second.vx")}
	// Cross the batch boundary and include nested files. The last directory
	// in lexical order wins, while files within a directory stay ascending.
	for i := 66; i >= 0; i-- {
		dir := fmt.Sprintf("dir%02d/", i)
		want = append(want, write(dir+"a.vx"), write(dir+"b.vx"), write(dir+"nested/name.vx"))
	}
	if got := workspaceSources([]string{root}); !slices.Equal(got, want) {
		t.Fatalf("unexpected workspace traversal: %v", got)
	}
}

func TestReferenceIndexUsesWatchedSourcesAndOpenBuffers(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "client.vx")
	api := filepath.Join(root, "api.vx")
	write := func(path, source string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	before, after, _ := strings.Cut("export const inv^^^oiceTotal = 1", "^^^")
	write(api, before+after)
	doc := Open(URI(api), before+after)
	const use = "import { invoiceTotal } from \"./api\"\nconsole.log(invoiceTotal)"
	write(path, use)
	var buffer *Document
	index := &ImportIndex{Watched: true}
	w := Workspace{Roots: []string{root}, Imports: index, OpenDocument: func(uri string) *Document {
		if uri == URI(path) {
			return buffer
		}
		return nil
	}}
	check := func(want int) {
		t.Helper()
		refs := w.References(doc, Position{Character: len(before)}, true)
		if len(refs) != want {
			t.Fatalf("want %d references, got %+v", want, refs)
		}
	}
	check(3)
	// A watched workspace retains its disk snapshot until the notification.
	write(path, "export const unrelated = 0")
	check(3)
	buffer = Open(URI(path), use+"\nconsole.log(invoiceTotal)")
	check(4)
	index.Clear()
	check(4)
	buffer = nil
	check(1)
	write(path, use)
	index.Clear()
	check(3)
	index.Watched = false
	write(path, "export const unrelated = 0")
	check(1)
	write(path, use)
	check(3)
}

func TestReferenceSourceBudgetAndRoots(t *testing.T) {
	root := t.TempDir()
	index := &ImportIndex{Watched: true, referenceBytes: referenceSourceBudget}
	w := Workspace{Roots: []string{root}, Imports: index}
	read := func(root string) {
		t.Helper()
		path := filepath.Join(root, "client.vx")
		if err := os.WriteFile(path, []byte("const x = 1"), 0600); err != nil {
			t.Fatal(err)
		}
		if file, err := w.referenceSource(path); err != nil || string(file.source) != "const x = 1" {
			t.Fatalf("disk fallback returned %q, %v", file.source, err)
		}
	}
	read(root)
	if len(index.referenceSources) != 0 {
		t.Fatal("retained a source over budget")
	}
	index.Clear()
	read(t.TempDir())
	if len(index.referenceSources) != 0 || index.referenceBytes != 0 {
		t.Fatal("retained a source outside the watched roots")
	}
	read(root)
	if len(index.referenceSources) != 1 || index.referenceBytes == 0 {
		t.Fatal("refresh did not restore the source budget")
	}
}
