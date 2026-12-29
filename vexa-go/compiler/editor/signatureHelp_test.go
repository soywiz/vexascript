package editor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSignatureHelpReusesImportedFunction(t *testing.T) {
	root := t.TempDir()
	pkg := filepath.Join(root, "node_modules", "helpers")
	if err := os.MkdirAll(pkg, 0755); err != nil {
		t.Fatal(err)
	}
	for file, source := range map[string]string{
		"package.json": `{"name":"helpers","types":"index.d.ts","main":"index.js"}`,
		"index.js":     "export function equal(a, b) { return a === b }",
		"index.d.ts": `export declare function equal(a: string, b: string): boolean
export interface Predicate { (left: string, right: string): boolean }
export declare const compare: Predicate`,
	} {
		if err := os.WriteFile(filepath.Join(pkg, file), []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	before, after, _ := strings.Cut(`equal("a", ^^^"b")`, "^^^")
	d := Open(URI(filepath.Join(root, "main.vx")), "import { equal, compare } from 'helpers'\n"+before+after+"\ncompare(\"a\", \"b\")")
	var probes []string
	w := Workspace{OpenDocument: func(uri string) *Document {
		probes = append(probes, uri)
		return nil
	}}
	help := w.SignatureHelp(d, Position{1, len(before)})
	if help == nil || help.ActiveParameter != 1 || help.Signatures[0].Label != "equal(a: string, b: string): boolean" {
		t.Fatalf("wrong signature: %+v", help)
	}
	w.SignatureHelp(d, Position{2, len(`compare("a", `)})
	if len(probes) != 0 {
		t.Fatalf("reopened %v to look for a constructor", probes)
	}
}
