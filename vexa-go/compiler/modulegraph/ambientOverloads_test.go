package modulegraph

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestAmbientOverloadsThroughBarrel(t *testing.T) {
	dir := t.TempDir()
	declarations := filepath.Join(dir, "node_modules", "@types", "node")
	if err := os.MkdirAll(declarations, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(`{"compilerOptions":{"types":["node"]}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(declarations, "package.json"), []byte(`{"name":"@types/node","types":"index.d.ts"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(declarations, "index.d.ts"), []byte(`declare module "values" {
    export type LookupKey = number | string
    export interface Flags { verbose?: boolean }
}
declare module "bridge" {
    export * from "values"
}
declare module "events" {
    import { LookupKey, Flags } from "bridge"
    export class Emitter {
        on(event: string, handler: (...args: any[]) => void): this
        on(event: "change", handler: (code: number, label: string) => void): this
    }
    export function load(path: LookupKey, options?: (Flags & { detailed?: false }) | null): string
    export function load(path: LookupKey, options: Flags & { detailed: true }): number
    export function load(path: LookupKey, format: string): boolean
    export function run(options?: Flags): Emitter
    export function run(id: number, label: string, options: Flags): Emitter
}`), 0600); err != nil {
		t.Fatal(err)
	}
	program, err := syntax.Parse(`import { run, load } from "events"
val basic: string = load("id")
val enabled: number = load("id", { detailed: true })
val text: boolean = load("id", "yes")
fun launch(start: typeof run = run) {
    val emitter = start(1, "test", { verbose: true })
    emitter.on("change", (code, label) => {
        val n: number = code
        val s: string = label
    })
}`, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	var resolver EditorDeclarations
	result := analysis.Analyze(program, resolver.Options(filepath.Join(dir, "main.vx"), program, nil))
	if len(result.Issues) != 0 {
		t.Errorf("unexpected diagnostics: %+v", result.Issues)
	}
	for i, typ := range []string{"string", "number", "boolean"} {
		expr := program.Body[i+1].(*syntax.Variable).Initializer
		if got := result.Types[expr]; got != typ {
			t.Errorf("expected %s, got %q", typ, got)
		}
	}
	expected := map[string]string{"code": "number", "label": "string"}
	syntax.Walk(program, func(node syntax.Node) {
		variable, ok := node.(*syntax.Variable)
		if !ok {
			return
		}
		if id, ok := variable.Initializer.(*syntax.Identifier); ok && result.Types[id] == expected[id.Name] {
			delete(expected, id.Name)
		}
	})
	if len(expected) != 0 {
		t.Errorf("missing contextual callback types: %v", expected)
	}
}
