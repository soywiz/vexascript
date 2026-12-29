package editor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestImplicitReceiverCompletions(t *testing.T) {
	const source = `class Brush {
    fun drawLine(x: number): void {}
    private fun drawSecret(): void {}
}
fun Brush.drawArc(): void {}
Brush(). {
    drawLine(0)
    dra^^^
}`
	before, after, _ := strings.Cut(source, "^^^")
	doc := Open(URI(filepath.Join(t.TempDir(), "main.vx")), before+after)
	position := Position{Line: strings.Count(before, "\n"), Character: len(before) - strings.LastIndex(before, "\n") - 1}
	items := (Workspace{}).Completions(doc, position, "")
	seen := map[string]int{}
	for _, item := range items {
		switch item.Label {
		case "drawLine", "drawArc":
			seen[item.Label]++
			if item.Kind != 3 || item.InsertText != item.Label+"($1)" || len(item.AdditionalTextEdits) != 0 ||
				!strings.HasPrefix(item.Detail, "In-scope method: ") {
				t.Errorf("expected a callable in-scope method, got %+v", item)
			}
		case "drawSecret":
			t.Errorf("inaccessible method offered: %+v", item)
		}
	}
	if seen["drawLine"] != 1 || seen["drawArc"] != 1 {
		t.Errorf("expected one completion per receiver method, got %v", seen)
	}
}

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
