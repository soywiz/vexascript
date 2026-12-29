package syntax

import "testing"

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
