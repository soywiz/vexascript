package analysis

import (
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestPackageClassMissingMember(t *testing.T) {
	for _, tc := range []struct {
		name, declarations, uses, missingOn string
	}{
		{"implements", `declare class Box implements Reader { read(): string; }
interface Reader { read(): string; }`, "box.read()\nbox.typo", "Box"},
		{"merged", `declare class Box { read(): string; }
interface Box { size: number; }`, "box.read()\nbox.size\nbox.typo", "Box"},
		{"optional", `declare class Box { read(): string; }`,
			"fun check(item: Box?) { item?.read(); item?.typo }", "Box?"},
		{"open", `declare class Box { size: number; }
interface Box { [key: string]: number; }`, "box.size\nbox.typo", ""},
		{"unresolved", `declare class Box { size: number; }
interface Box extends UnknownMixin {}`, "box.size\nbox.typo", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pkg, err := syntax.Parse(tc.declarations, lexer.Options{TypeScript: true})
			if err != nil {
				t.Fatal(err)
			}
			consumer, err := syntax.Parse("import { Box } from \"pkg\"\nval box = new Box()\n"+tc.uses, lexer.Options{})
			if err != nil {
				t.Fatal(err)
			}
			result := Analyze(consumer, Options{
				Types: map[string]TypeImport{"Box": {
					Declaration: pkg.Body[0], SourceProgram: pkg, SourcePath: "node_modules/pkg/index.d.ts",
					Siblings: pkg.Body, PackageDependency: true,
				}},
				Imports: map[string]ImportedType{"Box": {Class: true, Type: "Box"}},
			})
			if tc.missingOn == "" && len(result.Issues) == 0 {
				return
			}
			want := "Property 'typo' does not exist on type '" + tc.missingOn + "'"
			if tc.missingOn == "" || len(result.Issues) != 1 || result.Issues[0].Code != CodeMissingMember || result.Issues[0].Message != want {
				t.Fatalf("expected missing on %q, got %+v", tc.missingOn, result.Issues)
			}
		})
	}
}

func TestPackageRecordAliasMissingMember(t *testing.T) {
	pkg, err := syntax.Parse(`
type Ref<T> = { current: T | null }
type Dict<T> = Record<string, T>
`, lexer.Options{TypeScript: true})
	if err != nil {
		t.Fatal(err)
	}
	consumer, err := syntax.Parse(`
import type { Ref, Dict } from "pkg"
fun check(ref: Ref<string>, dict: Dict<string>) {
    ref.current
    dict.arbitrary
    ref.typo
}
`, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	types := make(map[string]TypeImport)
	for i, name := range []string{"Ref", "Dict"} {
		types[name] = TypeImport{
			Declaration: pkg.Body[i], SourceProgram: pkg, SourcePath: "node_modules/pkg/index.d.ts",
			Siblings: pkg.Body, PackageDependency: true,
		}
	}
	result := Analyze(consumer, Options{Types: types})
	if len(result.Issues) != 1 || result.Issues[0].Code != CodeMissingMember || result.Issues[0].Message != "Property 'typo' does not exist on type 'Ref'" {
		t.Fatalf("expected one error on ref.typo, got %+v", result.Issues)
	}
}

func TestPackageConditionalIntersectionMembers(t *testing.T) {
	pkg := syntax.ParseDeclarations(`
type Table<T> = { rows: number } & Extras<T, Features>;
interface Features { sortable: { sort: boolean } }
type Broad<T> = 0 extends 1 & T ? true : false;
type Entries<T> = [T] extends [never] ? {} : T;
type Extras<T, M> = Broad<T> extends true ? M[keyof M] : Entries<M[Extract<keyof T, keyof M>]>;
`)
	consumer, err := syntax.Parse(`
import type { Table } from "pkg"
fun read(simple: Table<{ selected: true }>, enabled: Table<{ sortable: true }>, broad: Table<any>) {
    simple.rows
    enabled.sort
    broad.sort
    simple.sort
}
`, lexer.Options{})
	if err != nil {
		t.Fatal(err)
	}
	result := Analyze(consumer, Options{
		Types: map[string]TypeImport{"Table": {
			Declaration: pkg.Body[0], SourceProgram: pkg, SourcePath: "node_modules/pkg/index.d.ts",
			Siblings: pkg.Body, PackageDependency: true,
		}},
	})
	if len(result.Issues) != 1 || result.Issues[0].Code != CodeMissingMember || result.Issues[0].Range.Start.Line != 6 {
		t.Fatalf("expected one error on simple.sort, got %+v", result.Issues)
	}
}
