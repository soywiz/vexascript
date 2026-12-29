package modulegraph

import (
	"path/filepath"
	"strconv"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestWatchedNamespaceMissesStayBounded(t *testing.T) {
	root := t.TempDir()
	page, api := filepath.Join(root, "page.vx"), filepath.Join(root, "api.vx")
	program := syntax.ParseDeclarations("export interface User { name: string }")
	var resolver EditorDeclarations
	load := func(file string) (*syntax.Program, bool) { return program, file == api }
	for i := range 512 {
		input := syntax.ParseDeclarations("import * as api from './api.vx'\napi.missing" + strconv.Itoa(i))
		ns := resolver.Options(page, input, load).Types["api"]
		if ns.Namespace == nil || ns.Namespace("User").Declaration == nil || ns.Namespace("missing"+strconv.Itoa(i)).Declaration != nil {
			t.Fatal("lost the namespace or resolved a missing export")
		}
	}
	if count := len(resolver.sources.editorExports); count > 257 {
		t.Fatalf("retained %d exports after repeated misses", count)
	}
	for _, cache := range resolver.sources.lookupTypes {
		if len(cache) > 257 {
			t.Fatalf("retained %d type lookups after repeated misses", len(cache))
		}
	}
}

func TestNamespaceLookupDoesNotSharePrivateNames(t *testing.T) {
	path := filepath.Join(t.TempDir(), "api.d.ts")
	program := syntax.ParseDeclarations("interface Hidden { value: number }\nexport declare class Public {}")
	sources := newDeclarationSources()
	sources.programs[sources.identity(path)] = program
	for _, rank := range []int{1, 2} {
		namespace := sources.typeImportAt(exportedDeclaration{namespace: path}, rank)
		exported := namespace.Namespace("Public")
		if exported.Declaration == nil || exported.Lookup("Hidden").Declaration == nil {
			t.Fatal("missing export or its file-local type")
		}
		if namespace.Namespace("Hidden").Declaration != nil {
			t.Fatal("the file-local type leaked through a namespace import")
		}
		// Creating another inline import must reuse both hits and misses.
		again := sources.typeImportAt(exportedDeclaration{namespace: path}, rank)
		if again.Namespace("Public").Declaration != exported.Declaration || again.Namespace("Hidden").Declaration != nil {
			t.Fatal("inconsistent namespace resolution")
		}
		if len(sources.lookupTypes) != 2*rank {
			t.Fatalf("expected separate namespace and local lookups per rank, got %d", len(sources.lookupTypes))
		}
	}
}

func TestEditorDeclarationsReuseDependenciesExceptWhenCyclic(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "page.vx")
	api := filepath.Join(root, "api.vx")
	for _, prefix := range []string{"", "import { title } from './page.vx'\nexport const copy = title\n"} {
		var resolver EditorDeclarations
		var first *syntax.Program
		var page *syntax.Program
		load := func(file string) (*syntax.Program, bool) {
			if file == path {
				return page, true
			}
			if file != api {
				return nil, false
			}
			return syntax.ParseDeclarations(prefix + "export interface User { name: string }"), true
		}
		for _, title := range []string{"'test'", "123"} {
			page = syntax.ParseDeclarations("import { User } from './api.vx'\nexport const title = " + title)
			options := resolver.Options(path, page, load)
			if options.Types["User"].Declaration == nil {
				t.Fatal("lost the imported interface")
			}
			resolver.DiagnoseImports(path, page, load)
			apiProgram := resolver.sources.program(api)
			if first != nil && (first == apiProgram) != (prefix == "") {
				t.Fatalf("unexpected program reuse for %q", prefix)
			}
			first = apiProgram
		}
	}
}
