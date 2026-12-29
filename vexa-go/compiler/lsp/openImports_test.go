package lsp

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
)

func TestOpenImportChanges(t *testing.T) {
	for _, watched := range []bool{false, true} {
		t.Run(fmt.Sprintf("watched=%t", watched), func(t *testing.T) { testOpenImportChanges(t, watched) })
	}
}

func testOpenImportChanges(t *testing.T, watched bool) {
	root := t.TempDir()
	api := filepath.Join(root, "api.vx")
	original := "export class Account { name(): string { return 'Ada' } }"
	if err := os.WriteFile(api, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	s.imports.Watched = watched
	send := func(method string, params any) {
		t.Helper()
		payload, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.notify(jsonrpc.Request{Method: "textDocument/" + method, Params: payload}); err != nil {
			t.Fatal(err)
		}
	}
	open := func(file, source string) string {
		uri := editor.URI(filepath.Join(root, file))
		send("didOpen", map[string]any{"textDocument": textDocument{URI: uri, Version: 1, Text: source}})
		return uri
	}
	apiURI := open("api.vx", original)
	user := open("user.vx", "import { Account } from \"./api.vx\"\nfunction show(a: Account) { return a.name() }")
	other := open("other.vx", "const n = 1")
	report := func(want int) {
		t.Helper()
		doc := s.workspace().OpenDocument(user)
		got := s.documentReport(user, openDocument{Document: doc, version: 1})
		if len(got.Items) != want || (want > 0 && got.Items[0].Code != "MYL2004") {
			t.Fatalf("want %d missing member errors, got %v", want, got.Items)
		}
	}
	change := func(version int, text string) {
		send("didChange", map[string]any{
			"textDocument":   textDocument{URI: apiURI, Version: version},
			"contentChanges": []map[string]string{{"text": text}},
		})
	}
	report(0)
	before := s.documentArtifacts(user)
	unrelated := s.documentArtifacts(other)
	change(2, original)
	if s.documentArtifacts(user) != before {
		t.Error("identical text discarded the consumer's diagnostics")
	}
	change(3, "export class Account { email(): string { return 'Ada' } }")
	report(1)
	send("didClose", map[string]any{"textDocument": textDocument{URI: apiURI}})
	report(0)
	if s.documentArtifacts(other) != unrelated {
		t.Error("editing the dependency discarded unrelated diagnostics")
	}
}

func TestWatchedImportMappingRefresh(t *testing.T) {
	root := t.TempDir()
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	s.imports.Watched = true
	uri := editor.URI(filepath.Join(root, "user.vx"))
	s.documentURIs = []string{uri}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("one.vx", "export class User { name: string }")
	write("two.vx", "export class User { age: number }")
	write("vexascript.json", `{"imports":{"api":"./one.vx"}}`)
	src := "import { User } from 'api'\nfunction show(u: User) { return u.name }"
	s.docs[uri] = s.analyzeDocument(uri, src, 1)
	check := func(want int) {
		t.Helper()
		items := s.documentReport(uri, s.currentDocument(uri)).Items
		if len(items) != want || want > 0 && items[0].Code != "MYL2004" {
			t.Fatalf("want %d missing member errors, got %v", want, items)
		}
	}
	check(0)
	write("vexascript.json", `{"imports":{"api":"./two.vx"}}`)
	if err := s.notify(jsonrpc.Request{Method: "workspace/didChangeWatchedFiles", Params: json.RawMessage(`{}`)}); err != nil {
		t.Fatal(err)
	}
	check(1)
}

func TestWatchedImportsFollowCurrentSource(t *testing.T) {
	root := t.TempDir()
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	s.imports.Watched = true
	uri := editor.URI(filepath.Join(root, "page.vx"))
	for i := 1; i <= 40; i++ {
		file := fmt.Sprintf("api%d.vx", i)
		path := filepath.Join(root, file)
		if err := os.WriteFile(path, []byte("export const n = 1"), 0600); err != nil {
			t.Fatal(err)
		}
		src := fmt.Sprintf("import { n } from './%s'\nconsole.log(n)", file)
		doc := s.analyzeDocument(uri, src, 2*i)
		s.docs[uri] = doc
		warm := s.analyzeDocument(uri, src+"\n", 2*i+1)
		s.docs[uri] = warm
		if warm.declarations == nil || doc.declarations != warm.declarations {
			t.Fatal("body edit discarded the dependency graph")
		}
		if !warm.dependencies[editor.URI(path)] || len(warm.dependencies) != 1 {
			t.Fatalf("stale dependency paths after changing imports: %v", warm.dependencies)
		}
	}
}
