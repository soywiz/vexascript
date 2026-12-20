package lsp

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/internal/editor"
	"github.com/soywiz/vexascript/internal/jsonrpc"
)

func TestOpenImportChanges(t *testing.T) {
	root := t.TempDir()
	api := filepath.Join(root, "api.vx")
	original := "export class Account { name(): string { return 'Ada' } }"
	if err := os.WriteFile(api, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	s := server{docs: make(map[string]openDocument), out: io.Discard}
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
