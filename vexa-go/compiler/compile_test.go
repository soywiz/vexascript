package compiler

import (
	"os"
	"testing"
)

func TestCompileRecoveredSource(t *testing.T) {
	input, err := os.ReadFile("../../testFixtures/parity/compiler/recovered.input")
	if err != nil {
		t.Fatal(err)
	}
	source := string(input)
	_, err = ParseSource(source, "sample.vx", Strict)
	if issue, ok := ParseIssue(err); !ok || issue.Code != "MYL1000" {
		t.Fatalf("expected a parser error, got %v", err)
	}
	program, err := ParseSource(source, "sample.vx", ForEditor)
	if err != nil || len(program.RecoveredErrors) == 0 {
		t.Fatalf("expected recovery with parser issues, got %v", err)
	}
	result := CompileParsedSource(program, CompileOptions{})
	for _, issue := range result.Issues {
		if issue.Message == "Undefined variable 'missing'" {
			return
		}
	}
	t.Fatalf("missing semantic diagnostic after recovery: %v", result.Issues)
}

func TestTokenizeError(t *testing.T) {
	program, err := ParseSource(`"unterminated`, "sample.vx", Strict)
	issue, ok := ParseIssue(err)
	if program != nil || !ok || issue.Code != "MYL1001" || CompileParsedSource(program, CompileOptions{}) != nil {
		t.Fatalf("expected a tokenizer error without an AST or analysis, got %v", err)
	}
}

func TestRecoverTopLevelStatements(t *testing.T) {
	for _, broken := range []string{"val x = 2 |> + 1", "val x = [a b]", "val x = (10 + )"} {
		source := "val before = 1\n" + broken + "\nval after = missing"
		if _, err := ParseSource(source, "sample.vx", Strict); err == nil {
			t.Fatalf("strict parser accepted %q", broken)
		}
		program, err := ParseSource(source, "sample.vx", ForEditor)
		if err != nil || len(program.RecoveredErrors) != 1 || len(program.Body) != 2 {
			t.Errorf("expected both neighbouring declarations after %q, got %v, %v", broken, program, err)
			continue
		}
		checked := CompileParsedSource(program, CompileOptions{})
		if len(checked.Issues) != 1 || checked.Issues[0].Message != "Undefined variable 'missing'" {
			t.Errorf("wrong semantic diagnostics after %q: %v", broken, checked.Issues)
		}
	}
}
