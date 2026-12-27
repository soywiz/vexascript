package modulegraph

import (
	"path/filepath"
	"testing"

	"github.com/soywiz/vexascript/internal/syntax"
)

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
