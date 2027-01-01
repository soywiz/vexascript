package syntax

import "testing"

func TestQualifiedExportImportKeepsAmbientGlobals(t *testing.T) {
	program := ParseDeclarations(`declare module "codec" {
		export import parse = globalThis.codec.parse;
		global { type Encoding = "text" | "binary"; }
	}`)
	if program == nil || len(program.Body) != 1 {
		t.Fatal("lost ambient module after qualified export alias")
	}
	members := program.Body[0].(*Namespace).Body.Body
	alias := (*members[0].(*Export).Specifiers)[0]
	foundGlobal := false
	Walk(program, func(node Node) {
		if declaration, ok := node.(*TypeAlias); ok && declaration.Name.Name == "Encoding" {
			foundGlobal = true
		}
	})
	if len(members) != 2 || alias.LocalName() != "globalThis.codec.parse" || !foundGlobal {
		t.Fatalf("qualified alias or global was lost: %+v", members)
	}
}

func TestPackageDeclarationsKeepFollowingExports(t *testing.T) {
	for _, source := range []string{
		"export import Visible = Internal;",
		"type Guard<T> = { check(value: unknown): asserts value is T };",
		"type Deferred<T> = ReturnType<typeof createDeferred<T>>;",
	} {
		program := ParseDeclarations(source + "\nexport function render(): void;")
		if program == nil || len(program.Body) != 2 {
			t.Errorf("lost the export following %s", source)
			continue
		}
		if exported, ok := program.Body[0].(*Export); ok {
			if exported.Specifiers == nil || len(*exported.Specifiers) != 1 {
				t.Fatal("expected a single alias")
			}
			alias := (*exported.Specifiers)[0]
			if alias.Exported.Name != "Visible" || alias.LocalName() != "Internal" {
				t.Fatalf("wrong alias: %+v", alias)
			}
		}
	}
}
