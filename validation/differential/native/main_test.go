package main

import "testing"

func TestProbe(t *testing.T) {
	ok := inspect("const x: number = 4\nconst answer = x + 3")
	if ok.Code == "" || ok.Code != ok.Unchecked || ok.Type != "number" || len(ok.Issues) != 0 || !ok.Stable {
		t.Fatalf("valid program: %#v", ok)
	}
	bad := inspect("const answer: string = 4")
	if len(bad.Issues) == 0 || bad.Issues[0].Code != "MYL2002" || bad.Code != "" {
		t.Fatalf("wrong negative diagnostics: %#v", bad)
	}
	for _, source := range []string{"val x = (1 + )", "val x = \""} {
		if got := inspect(source); len(got.Issues) == 0 || got.Code != "" {
			t.Fatalf("invalid syntax: %#v", got)
		}
	}
}

func TestResolvedTypes(t *testing.T) {
	for _, source := range []string{
		"function identity<T>(a: T): T { return a }\nconst answer = identity<number>(4)",
		"type Pair<T> = { value: T }\nconst pair: Pair<number> = { value: 4 }\nconst answer = pair.value",
	} {
		if got := inspect(source); got.Type != "number" {
			t.Errorf("%s\nexpected number, got %s", source, got.Type)
		}
	}
}

func TestNestedMismatchBoundaries(t *testing.T) {
	got := inspect("const x: string = ((1 + 2) * (3 - 4))")
	if len(got.Issues) != 2 || got.Issues[1].Message != "Nested type mismatch: expression '1 ... 4' is 'number' but expected 'string'" || got.Issues[1].Range != [4]int{0, 20, 0, 21} {
		t.Errorf("unexpected diagnostics: %+v", got.Issues)
	}
}

func TestExtensionReceiverPrecedence(t *testing.T) {
	got := inspect("fun number.twice(): number => this * 2\nval answer = (2 + 3).twice()")
	want := "function number$$twice$$void($this) {\nreturn $this * 2;\n}\nconst answer = number$$twice$$void((2 + 3));"
	if got.Code != want {
		t.Errorf("expected %q, got %q", want, got.Code)
	}
}
