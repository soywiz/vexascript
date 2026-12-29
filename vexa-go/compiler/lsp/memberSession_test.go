package lsp

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
	"github.com/soywiz/vexascript/vexa-go/compiler/utils/jsonrpc"
)

func TestMemberPrefixSession(t *testing.T) {
	root := t.TempDir()
	api := filepath.Join(root, "api.vx")
	if err := os.WriteFile(api, []byte("export interface Field { name: string; \"data-id\": number }"), 0600); err != nil {
		t.Fatal(err)
	}
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	msg := func(method string, params any) jsonrpc.Request {
		t.Helper()
		payload, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		return jsonrpc.Request{Method: method, Params: payload}
	}
	send := func(method string, params any) {
		t.Helper()
		if err := s.notify(msg(method, params)); err != nil {
			t.Fatal(err)
		}
	}
	s.initialize(msg("initialize", map[string]any{"rootUri": editor.URI(root), "initializationOptions": map[string]bool{"workspaceFileWatcher": true}}))
	uri := editor.URI(filepath.Join(root, "main.vx"))
	before, after, _ := strings.Cut("function read(f: Field) { return f.^^^ }", "^^^")
	header := "import { Field } from \"./api.vx\"\n"
	source := func(name string) string { return header + before + name + after }
	send("textDocument/didOpen", map[string]any{"textDocument": textDocument{URI: uri, Text: source("name"), Version: 1}})
	change := func(version int, text string) {
		t.Helper()
		send("textDocument/didChange", map[string]any{"textDocument": textDocument{URI: uri, Version: version}, "contentChanges": []map[string]string{{"text": text}}})
	}
	complete := func(prefix string, want ...string) []editor.CompletionItem {
		t.Helper()
		reply := s.request(msg("textDocument/completion", map[string]any{"textDocument": textDocument{URI: uri}, "position": editor.Position{Line: 1, Character: len(before) + len(prefix)}}))
		var items []editor.CompletionItem
		if err := json.Unmarshal(reply.Result, &items); err != nil || len(items) != len(want) {
			t.Fatalf("completion at %q: %v %s", prefix, err, reply.Result)
		}
		for i, name := range want {
			if items[i].Label != name {
				t.Fatalf("expected %s, got %v", name, items)
			}
		}
		return items
	}
	complete("", "name", "data-id")
	change(2, source("d"))
	items := complete("d", "data-id")
	if s.docs[uri].Analysis != nil {
		t.Fatal("typing the member reanalyzed its receiver")
	}
	if items[0].TextEdit == nil || items[0].TextEdit.Range.End.Character != len(before)+1 {
		t.Fatalf("stale edit: %+v", items[0].TextEdit)
	}
	change(3, source("dat"))
	items = complete("da", "data-id")
	if items[0].TextEdit.Range.End.Character != len(before)+3 {
		t.Fatalf("incomplete replacement: %+v", items[0].TextEdit)
	}
	report := s.documentReport(uri, s.currentDocument(uri))
	if len(report.Items) != 1 || !strings.Contains(report.Items[0].Message, "dat") {
		t.Fatalf("stale diagnostics: %+v", report)
	}
	change(4, source("name")+"\nconst n = 1")
	if s.docs[uri].Analysis == nil {
		t.Fatal("unrelated change reused member session")
	}
	complete("", "name", "data-id")
	send("textDocument/didOpen", map[string]any{"textDocument": textDocument{URI: editor.URI(api), Text: "export interface Field { native: boolean }", Version: 1}})
	complete("n", "native")
	send("textDocument/didClose", map[string]any{"textDocument": textDocument{URI: editor.URI(api)}})
	complete("", "name", "data-id")
	if err := os.WriteFile(api, []byte("export interface Field { id: number }"), 0600); err != nil {
		t.Fatal(err)
	}
	send("workspace/didChangeWatchedFiles", map[string]any{})
	complete("", "id")

	// External changes affect both the member session and the import index,
	// even when neither the consumer nor its imported interface changed.
	extra := filepath.Join(root, "extra.vx")
	for _, name := range []string{"zzHours", "zzMinutes"} {
		if err := os.WriteFile(extra, []byte("export val Field."+name+" => this.id"), 0600); err != nil {
			t.Fatal(err)
		}
		send("workspace/didChangeWatchedFiles", map[string]any{})
		complete("", name, "id")
	}
	if err := os.Remove(extra); err != nil {
		t.Fatal(err)
	}
	send("workspace/didChangeWatchedFiles", map[string]any{})
	complete("", "id")
}
