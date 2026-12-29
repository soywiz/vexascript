package editor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestImplicitReceiverCompletions(t *testing.T) {
	source, err := os.ReadFile("../../../testFixtures/parity/member-completions/implicit-method.input")
	if err != nil {
		t.Fatal(err)
	}
	before, after, _ := strings.Cut(string(source), "^^^")
	doc := Open(URI(filepath.Join(t.TempDir(), "main.vx")), before+after)
	position := Position{Line: strings.Count(before, "\n"), Character: len(before) - strings.LastIndex(before, "\n") - 1}
	items := (Workspace{}).Completions(doc, position, "")
	expected := map[string]string{
		"drawEvent":       "<K extends keyof PenOptions>(key: K, handler: (e: PenOptions[K]) => void) => void",
		"drawConfig":      "(key: \"a|b:c\" | number, onDraw: (value: string) => void) => void",
		"drawItem":        "<T extends string>(value: T) => T",
		"drawAll":         "() => string[]",
		"drawKey":         "<K extends keyof PenOptions>(key: K) => void",
		"drawWithDefault": "<T extends number = number>(width: T) => T",
		"drawCircle":      "(size?: number) => void",
		"drawReset":       "() => void",
		"drawStack":       "<U extends string[]>(...values: U) => U[0]",
		"drawWrap":        "<C extends number>(value: C) => C",
		"drawFirst":       "(values: string[]) => string",
		"drawOptions":     "(options: Partial<PenOptions>) => void",
		"drawLine":        "(x: number, width?: number) => Brush",
		"drawFill":        "(style?: Paint) => Brush",
		"drawArc":         "(width?: number) => void",
	}
	properties := map[string]string{
		"drawValue": "string", "drawValues": "string[]", "drawEnabled": "boolean", "drawHint": "boolean?",
	}
	seen := map[string]int{}
	for _, item := range items {
		if signature, ok := expected[item.Label]; ok {
			seen[item.Label]++
			if item.Kind != 3 || item.InsertText != item.Label+"($1)" || len(item.AdditionalTextEdits) != 0 ||
				item.Detail != "In-scope method: "+signature || item.SortText != "1-0-0-0-"+item.Label {
				t.Errorf("expected a callable in-scope method, got %+v", item)
			}
		} else if value, ok := properties[item.Label]; ok {
			seen[item.Label]++
			if item.Kind != 6 || item.InsertText != "" || item.Detail != "In-scope variable: "+value {
				t.Errorf("incorrect receiver property: %+v", item)
			}
		} else if item.Label == "drawCallback" {
			seen[item.Label]++
			if item.Kind != 6 || item.InsertText != "" || !strings.Contains(item.Detail, " | null") || strings.Contains(item.Detail, "undefined") {
				t.Errorf("lost nullable callback type: %+v", item)
			}
		} else if item.Label == "drawSecret" || item.Label == "drawGlobal" {
			t.Errorf("inaccessible method offered: %+v", item)
		}
	}
	if seen["drawCallback"] != 1 {
		t.Errorf("expected one nullable callback, got %d", seen["drawCallback"])
	}
	for name := range properties {
		if seen[name] != 1 {
			t.Errorf("expected one completion for %s, got %d", name, seen[name])
		}
	}
	for name := range expected {
		if seen[name] != 1 {
			t.Errorf("expected one completion for %s, got %d", name, seen[name])
		}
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
