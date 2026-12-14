package analysis

import (
	"testing"

	"github.com/soywiz/vexascript/internal/syntax"
)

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
