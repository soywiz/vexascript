package analysis

import (
	"fmt"
	"strings"
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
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

func TestConditionalProjectionKeepsTheSelectedFieldScope(t *testing.T) {
	source := standardGlobals().child()
	reads := 0
	source.lookupImport = func(name string) TypeImport {
		if name == "Unrelated" {
			reads++
		}
		return TypeImport{}
	}
	fields := &typeShape{fields: []typeField{
		{name: "id", member: typeMember{name: "number", scope: source}},
		{name: "other", member: typeMember{name: "Unrelated", scope: source}},
	}}
	container := &typeShape{fields: []typeField{
		{name: "payload", member: typeMember{scope: source, shape: fields}},
	}}
	caller := standardGlobals().child()
	caller.arguments = map[string]typeMember{"T": {scope: source, shape: container}}
	value := typeMember{name: `T extends { payload: any } ? T["payload"] : never`, scope: caller}
	field, ok := value.at(`"id"`, make(map[aliasReference]bool))
	if !ok || field.name != "number" || field.scope != source || reads != 0 {
		t.Fatalf("field = %q, original scope = %v, unrelated imports = %d", field.name, field.scope == source, reads)
	}
	caller.arguments["Fields"] = typeMember{scope: source, shape: fields}
	caller.arguments["Selected"] = typeMember{
		scope: caller,
		name:  `{ [K in keyof Fields as Fields[K] extends number ? K : never]: Fields[K] }`,
	}
	view := typeMember{name: `{ [K in keyof Selected]: Selected[K] }`, scope: caller}
	field, ok = view.at(`"id"`, make(map[aliasReference]bool))
	if !ok || field.name != "number" || field.scope != source || reads != 0 {
		t.Fatalf("mapped field = %q, original scope = %v, unrelated imports = %d", field.name, field.scope == source, reads)
	}
	// Renaming can map a different source key onto the requested key.
	renamed := typeMember{name: `{ [K in keyof Fields as K extends "id" ? "key" : never]: Fields[K] }`, scope: caller}
	field, ok = renamed.at(`"key"`, make(map[aliasReference]bool))
	if !ok || field.name != "number" || field.scope != source {
		t.Fatalf("renamed field = %q, original scope = %v", field.name, field.scope == source)
	}
}

func TestSharedMethodRequiresCompatibleSpecializations(t *testing.T) {
	owner := &syntax.Class{TypeParameters: []*syntax.TypeParameter{{Name: &syntax.Identifier{Name: "T"}}}}
	method := &syntax.Method{ReturnType: &syntax.Identifier{Name: "T"}}
	branch := func(argument string) typeMember {
		origin := standardGlobals().child()
		origin.arguments = map[string]typeMember{"T": {name: argument, scope: standardGlobals()}}
		return typeMember{method: method, methodOwner: owner, scope: origin}
	}
	left, right := branch("string"), branch("number")
	if sharedMethod([]typeMember{left, right}) {
		t.Fatal("read(): T would expose the first branch's return type")
	}
	if !sharedMethod([]typeMember{left, branch("string")}) {
		t.Fatal("equal arguments should preserve the shared method")
	}
	method.ReturnType = &syntax.Identifier{Name: "void"}
	method.Parameters = []*syntax.Parameter{{TypeAnnotation: &syntax.Identifier{Name: "Array<T>"}}}
	if sharedMethod([]typeMember{left, right}) {
		t.Fatal("write(values: Array<T>) accepts different arguments in each branch")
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

func TestInheritedFieldRetainsConsumerAugmentations(t *testing.T) {
	base := syntax.ParseDeclarations("class Base { view: View }")
	class := base.Body[0].(*syntax.Class)
	provider := Analyze(base, Options{SourcePath: "base.vx"})
	info := provider.classes["Base"]
	consumer, err := syntax.Parse(`
import { Base } from "./base.vx"
class Child extends Base { draw() { view.resize(42) } }
`, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	globals := syntax.ParseDeclarations("interface View { resize(width: number): void }")
	result := Analyze(consumer, Options{
		SourcePath: "consumer.vx", TrackScopes: true,
		AmbientDeclarations: globals.Body,
		Imports:             map[string]ImportedType{"Base": {Type: "Base", Class: true, classInfo: &info}},
		Types:               map[string]TypeImport{"Base": {Declaration: class, SourcePath: "base.vx", Siblings: base.Body, LexicalProgram: base}},
	})
	if len(result.Calls) != 1 || strings.Join(result.InlayParameters(result.Calls[0]), ",") != "width" {
		t.Fatal("the inherited field did not resolve its augmented method")
	}
}
