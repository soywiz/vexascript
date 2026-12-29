package lsp

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/editor"
)

func TestPackageMemberDiagnostics(t *testing.T) {
	root := t.TempDir()
	pkg := filepath.Join(root, "node_modules", "widget")
	if err := os.MkdirAll(pkg, 0755); err != nil {
		t.Fatal(err)
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(pkg, name), []byte(text), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write("package.json", `{"name":"widget","types":"index.d.ts"}`)
	write("index.d.ts", `
export * as tools from "./tools"
export declare class Base { run(): void }
export interface Worker extends Base { active: boolean }
export declare class Worker extends Base { idle: boolean }
export declare class Other { run(): void }
export type Runner = Worker | Other
export type Named = Worker & { name: string }
export type Open = Worker & { [key: string]: any }
export interface Bag { [key: string]: any; label: string }
export interface Indexed { [key: string]: any }
export declare class Indexed extends Base {}
export interface Augmented extends Mixins.Renderable, Base {}
export declare class Augmented extends Base {}
export declare function make(): Named
export declare function choose(): Runner
`)
	write("tools.d.ts", "export declare function run(): void")
	if err := os.WriteFile(filepath.Join(root, "methods.vx"), []byte("import { Base } from 'widget'\nfun Base.attach() {}"), 0644); err != nil {
		t.Fatal(err)
	}
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	uri := editor.URI(filepath.Join(root, "test.vx"))
	const src = `import { Worker, tools, make, choose, Open, Bag, Indexed, Augmented } from 'widget'
import { attach } from './methods.vx'
const worker = new Worker()
worker.attach()
worker.active
worker.run()
worker.missingBase()
tools.run()
tools.missingExport()
const chosen = choose()
chosen.run()
chosen.missingUnion()
const named = make()
named.name
named.missingIntersection
function check(open: Open) { return open.dynamic }
function lookup(bag: Bag, indexed: Indexed) { return [bag.extra, indexed.extra] }
function augmented(view: Augmented) { return view.label.startsWith("test") }
`
	doc := s.analyzeDocument(uri, src, 1)
	issues := s.documentDiagnostics(doc.Document)
	var got []string
	for _, issue := range issues {
		if issue.Severity == 1 {
			got = append(got, issue.Message)
		}
	}
	for _, name := range []string{"missingBase", "missingExport", "missingUnion", "missingIntersection"} {
		if !strings.Contains(strings.Join(got, "\n"), name) {
			t.Errorf("no error for %s", name)
		}
	}
	if len(got) != 4 {
		t.Fatalf("unexpected diagnostics %q", got)
	}
}

func TestAmbientOverloadsAndGenericDefaults(t *testing.T) {
	root := t.TempDir()
	pkg := filepath.Join(root, "node_modules", "@types", "stream")
	if err := os.MkdirAll(pkg, 0755); err != nil {
		t.Fatal(err)
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, "vexascript.json"), `{"compilerOptions":{"types":["stream"]}}`)
	write(filepath.Join(pkg, "package.json"), `{"name":"@types/stream","types":"index.d.ts"}`)
	write(filepath.Join(pkg, "index.d.ts"), `declare module "transport" {
  class Message { id: string }
  class Client<T extends Message = Message> {
    send(callback?: () => void): void;
    send(data: string): void;
  }
  class Channel<A,B> {}
  type Listener<A, B> = (client: InstanceType<B> & { msg: InstanceType<A> }) => void
  function channel<A extends typeof Message = typeof Message, B extends typeof Client<InstanceType<A>> = typeof Client>(fn: Listener<A,B>): Channel<A,B>
}`)
	const src = `import { channel, type Message, type Client } from "transport"
function send(client: Client<Message>) { client.send("hello") }
function listen(c: ReturnType<typeof channel>) {}
const c = channel(client => { client.send("hello"); send(client) })
listen(c)`
	s := server{docs: make(map[string]openDocument), out: io.Discard}
	doc := s.analyzeDocument(editor.URI(filepath.Join(root, "main.vx")), src, 1)
	for _, issue := range s.documentDiagnostics(doc.Document) {
		if issue.Severity == 1 {
			t.Errorf("unexpected diagnostic: %s", issue.Message)
		}
	}
}
