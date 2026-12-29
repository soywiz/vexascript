package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestModuleParserPublishesDiagnosticsWhenRead(t *testing.T) {
	directory := t.TempDir()
	invalid := filepath.Join(directory, "invalid.vx")
	if err := os.WriteFile(invalid, []byte("val value = )\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	valid := filepath.Join(directory, "valid.vx")
	if err := os.WriteFile(valid, []byte("val value = 42\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	parser := newModuleParser(false)
	defer parser.workers.Wait()
	parser.prefetch(invalid)
	parser.prefetch(valid)

	var diagnostics bytes.Buffer
	if _, err := parser.read(valid, &diagnostics); err != nil || diagnostics.Len() != 0 {
		t.Fatalf("valid module: %v, diagnostics %q", err, diagnostics.String())
	}
	if _, err := parser.read(invalid, &diagnostics); err == nil || !strings.Contains(diagnostics.String(), "error MYL1000") {
		t.Fatalf("invalid module: %v, diagnostics %q", err, diagnostics.String())
	}
}
