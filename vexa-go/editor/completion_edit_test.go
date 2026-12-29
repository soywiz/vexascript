package editor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCompletionAtExistingMemberReusesAnalysis(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "api.vx"), []byte("export interface Account { name: string }"), 0600); err != nil {
		t.Fatal(err)
	}
	before, after, _ := strings.Cut("function show(user: Account) { return user.^^^name }", "^^^")
	doc := Open(URI(filepath.Join(root, "main.vx")), "import { Account } from \"./api.vx\"\n"+before+after)
	reads := 0
	workspace := Workspace{OpenDocument: func(string) *Document { reads++; return nil }}
	items := workspace.Completions(doc, Position{Line: 1, Character: len(before)}, "")
	if len(items) != 1 || items[0].Label != "name" {
		t.Fatalf("unexpected completion: %+v", items)
	}
	if reads > 0 {
		t.Fatalf("reopened imports %d times for an existing receiver", reads)
	}
}
