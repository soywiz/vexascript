package analysis

import (
	"fmt"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestIndexedTypeRequiresAnOuterIndex(t *testing.T) {
	for _, compound := range []string{
		`T extends { value: infer U } ? U : T["data"]`,
		`A | B["data"]`, `A & B["data"]`, `() => B["data"]`,
	} {
		if _, indexes := indexedType(compound); len(indexes) != 0 {
			t.Errorf("mistook a nested index for an index on %s", compound)
		}
	}
	base, indexes := indexedType(`(A | B)["data"]["key"]`)
	if base != "(A | B)" || strings.Join(indexes, ",") != `"data","key"` {
		t.Errorf("grouped index: %q, %q", base, indexes)
	}
}

func TestImportedScopesKeepSeparateLexicalPrograms(t *testing.T) {
	file := standardGlobals().child().child()
	fileProgram := &syntax.Program{}
	makeImport := func(target string) TypeImport {
		alias := &syntax.TypeAlias{
			Name:       &syntax.Identifier{Name: "Payload"},
			TargetType: &syntax.Identifier{Name: target},
		}
		body := []syntax.Node{alias}
		return TypeImport{
			SourcePath:     "module.d.ts",
			SourceProgram:  fileProgram,
			LexicalProgram: &syntax.Program{Body: body},
			Siblings:       body,
		}
	}

	left, right := makeImport("number"), makeImport("string")
	leftScope, rightScope := file.importScope(left), file.importScope(right)
	if file.importScope(left) != leftScope || file.importScope(right) != rightScope {
		t.Fatal("repeated imports from the same lexical program should share a scope")
	}
	if leftScope == rightScope || leftScope.resolveType("Payload") != "number" || rightScope.resolveType("Payload") != "string" {
		t.Fatal("imports from separate lexical programs must preserve their own aliases")
	}
}

func TestClassArgumentLabelPreservesRecursiveAndSharedAliases(t *testing.T) {
	file := standardGlobals().child()
	file.aliases = map[string]typeAlias{
		"Link": {scope: file, target: "{ readonly next?: Link }"},
	}
	names := make(map[typeMember]string)
	label := func(name string) string {
		return (typeMember{name: name, scope: file}).classArgumentLabel(names, 0)
	}
	if got := label("Link"); got != "{ readonly next?: Link }" {
		t.Errorf("recursive label = %q", got)
	}
	// The expanded tree would double in size at every level.
	child := "Link"
	for i := 0; i < 12; i++ {
		name := fmt.Sprintf("Node%d", i)
		file.aliases[name] = typeAlias{scope: file, target: fmt.Sprintf("{ left: %s, right: %s }", child, child)}
		child = name
	}
	if got := label(child); !strings.Contains(got, "Node") || len(got) > 16384 {
		t.Errorf("expected a bounded label with named subtrees, got %d bytes", len(got))
	}
}
