package analysis

import (
	"testing"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func TestInferTypeArgumentsFromOptionFields(t *testing.T) {
	for _, source := range []string{
		`function one<T>(arg: { item: T }): T { return arg.item }
const answer = one({ item: 12 })`,
		`interface Options<R> { data: ReadonlyArray<R> }
declare function one<T>(options: Options<T>): T;
const data: number[] = [1, 2]
const answer = one({ data })`,
		`type Extras<R> = R extends number ? { a?: string } : { b?: string }
type Options<R> = { data: ReadonlyArray<R> } & Extras<R>
declare function one<T>(options: Options<T>): T;
const data: number[] = [1, 2]
const answer = one({ data })`,
	} {
		program, err := syntax.Parse(source, lexer.Options{TypeScript: true})
		if err != nil {
			t.Fatal(err)
		}
		result := Analyze(program, Options{})
		if len(result.Issues) != 0 || len(result.Calls) != 1 || result.Types[result.Calls[0]] != "number" {
			t.Errorf("%s\nexpected number, got %+v and %+v", source, result.Types, result.Issues)
		}
	}
}

func TestPackageFactoryRetainsConsumerTypeArguments(t *testing.T) {
	pkg := syntax.ParseDeclarations(`
declare function one<T>(value: T): Factory<T>;
interface Factory<T> { make: () => Wrapper<T> }
interface Wrapper<T> { item: T }
`)
	consumer, err := syntax.Parse(`
import { one } from "pkg"
type Person = { name: string }
const person: Person = { name: "Ada" }
const factory = one(person)
factory.make().item.typo
const answer = factory.make().item.name
`, lexer.Options{TypeScript: true})
	if err != nil {
		t.Fatal(err)
	}
	result := Analyze(consumer, Options{
		Types: map[string]TypeImport{"one": {
			Declaration: pkg.Body[0], SourceProgram: pkg, SourcePath: "node_modules/pkg/index.d.ts",
			Siblings: pkg.Body, PackageDependency: true,
		}},
	})
	last := consumer.Body[len(consumer.Body)-1].(*syntax.Variable)
	if got := result.Types[last.Initializer]; got != "string" {
		t.Fatalf("expected string, got %q", got)
	}
	if len(result.Issues) != 1 || result.Issues[0].Code != CodeMissingMember || result.Issues[0].Message != "Property 'typo' does not exist on type 'Person'" {
		t.Fatalf("expected one missing Person member, got %+v", result.Issues)
	}
}
